"""Build the public progress file from manual batch manifests and read-only worker probes."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from microbench.verbs.grid import SCALES, points_for_run

from leaderboard import import_results, submit
from leaderboard.validate_macro import SCENARIOS


def workload(arguments: list[str]) -> tuple[str, int, int]:
    """Return the requested settings, number of measurement steps and number of index entries."""
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--phase", choices=submit.PHASES, required=True)
    parser.add_argument("--lane", choices=("micro", "macro", "all", "dataops"), required=True)
    parser.add_argument("--scales")
    parser.add_argument("--verbs")
    parser.add_argument("--axes")
    parser.add_argument("--macro-mode", choices=("simulation", "native-only", "both"))
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args(arguments)
    settings = []
    scales, modes = [], []
    dataops = 0
    if args.lane in ("all", "micro"):
        candidates = tuple(map(int, args.scales.split(","))) if args.scales else (SCALES if args.phase == "prod" else (1,))
        verbs = args.verbs.split(",") if args.verbs else []
        axes = args.axes.split(",") if args.axes else (["scale"] if args.phase == "alpha" else [])
        scales = [scale for scale in candidates if points_for_run(scale, verbs, axes)]
        label = "Microbenchmark W=" + ",".join(map(str, scales))
        if args.smoke:
            label += " (reduced repetitions)"
        settings.append(" · ".join([label, *verbs, *axes]))
    if args.lane == "dataops" or (args.lane == "all" and not args.smoke):
        dataops = 1
        settings.append("Data operations")
    if args.lane in ("all", "macro"):
        mode = args.macro_mode or ("both" if args.phase == "prod" else "simulation")
        modes = ["simulation", "native-only"] if mode == "both" else [mode]
        mode_labels = ["Simulation enabled" if m == "simulation" else "Native only" for m in modes]
        preset = "Standard workload" if args.phase == "prod" else "Reduced workload"
        settings.append(f"Macrobenchmark {preset}, {' + '.join(mode_labels)}")
    return " / ".join(settings), len(scales) + dataops + len(modes) * len(SCENARIOS), len(scales) + dataops + len(modes)


def log_progress(log: str) -> tuple[int, str]:
    finished: set[str] = set()
    status, mode = "Preparing worker", ""
    for line in log.splitlines():
        if micro := re.match(r"^=== \[micro:(?:smoke:)?W=(\d+)\]", line):
            status = f"Running Micro W={micro[1]}"
        elif re.match(r"^=== \[dataops\]", line):
            status = "Running Data ops"
        elif macro := re.match(r"^=== \[macro:(?:mini|full):(simulation|native-only)\]", line):
            mode = macro[1]
            status = f"Starting Macro ({mode})"
        elif attempt := re.match(r"^(\w+): attempt bb_[0-9a-f]{8},", line):
            if attempt[1] in SCENARIOS:
                status = f"Running {SCENARIOS[attempt[1]]} ({mode})"
        elif line.startswith(("verbs bb_", "dataops bb_")) or line.partition(": child ")[0] in SCENARIOS:
            path = line.rpartition("; ")[2].removeprefix(f"{submit.BOARD}/")
            if import_results.FILE_RE.fullmatch(path) and Path(path).name.startswith("bb_"):
                finished.add(path)
                status = "Finishing step"
    return len(finished), status


def worker_progress(worker: dict, scratch: Path, runs: Path, total: int) -> tuple[int | None, str]:
    state = worker["state"]
    if state == "launching":
        return 0, "Launching"
    if state == "published":
        return total, "Finished"
    if state == "pulled":
        return total, "Upload pending"
    if state == "failed":
        log = scratch / "worker.log"
        return (log_progress(log.read_text(errors="replace"))[0] if log.is_file() else None), "Stopped"
    key = submit.aws_runner.key_file_path(runs, worker["stack"])
    # Use the launcher’s known host and existing key. Do not start a worker, collect files or call AWS.
    command = ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", *submit.ssh_options(key, scratch),
               f"ubuntu@{worker['public_ip']}", submit.probe_command(milestones=True)]
    try:
        result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True, errors="replace", timeout=submit.PROBE_TIMEOUT_SEC, check=True)
    except (OSError, subprocess.SubprocessError):
        return None, "Worker unavailable"
    probe = submit.parse_probe_output(result.stdout)
    if probe is None:
        return None, "Worker unavailable"
    exit_code, alive, _, log = probe
    done, status = log_progress(log)
    if exit_code == 0:
        return total, "Awaiting collection"
    if exit_code is not None or not alive:
        return done, "Stopped"
    return done, status


def site_entries(live: str) -> tuple[set[str], set[str]]:
    shown, excluded = set(), set()
    for name, rows, omissions in (
        ("data.js", "verbs", "verbsExcluded"),
        ("data.js", "dataOps", "dataOpsExcluded"),
        ("macro-data.js", "macroCampaigns", "macroExcluded"),
    ):
        content = import_results.read_live(live, name)
        if content is None:
            raise ValueError(f"{name} is missing")
        index = import_results.index_constants(content.decode())
        shown.update(row["source"] for row in index.get(rows, []))
        excluded.update(row.get("source") for row in index.get(omissions, []) if row.get("source"))
    return shown, excluded


def publication(receipt_path: Path, state: str, entries: tuple[set[str], set[str]] | None, total: int) -> str:
    if not receipt_path.is_file():
        if state == "published":
            return "Awaiting import"
        return "Not published" if state == "failed" else "Not yet"
    receipt = json.loads(receipt_path.read_text())
    if receipt["status"] == "rejected":
        return "Excluded at import"
    if entries is None:
        return "Could not verify"
    shown, excluded = entries
    sources = {name for name in receipt["marker"]["files"] if "/verbs/" in name or "/dataops/" in name or "/campaign_" in name}
    # If two submissions conflict on the same path, the path alone is not proof of ownership.
    if sources & shown & excluded:
        return "Conflicting record"
    count = len(sources & shown)
    if sources and sources <= excluded:
        return "Excluded from leaderboard"
    return f"{count}/{total} shown"


def snapshot(runs: Path, state: import_results.State, live: str) -> dict:
    if not runs.is_dir():
        raise FileNotFoundError(f"Manual submission directory not found: {runs}")
    try:
        entries = site_entries(live)
    except (import_results.ImportFailed, OSError, ValueError, KeyError):
        print("progress: could not verify the served indexes", file=sys.stderr)
        entries = None
    batches = []
    for path in submit.batches_dir(runs).glob("*.json"):
        manifest = submit.load_manifest(runs, path.stem)
        phase, batch = manifest["phase"], manifest["batch"]
        # Version 1 manifests before progress reporting used the two fixed launch presets.
        settings, steps, results = workload(manifest.get("workload", list(submit.PHASES[phase].workload)))
        workers = manifest["workers"]
        with ThreadPoolExecutor() as pool:
            probes = {system: pool.submit(worker_progress, worker, runs / "submit" / batch / system, runs, steps)
                      for system, worker in workers.items()}
        rows = []
        for system, worker in workers.items():
            done, status = probes[system].result()
            receipt = state.receipt(import_results.MarkerId(import_results.MANUAL, batch, system))
            rows.append({"system": manifest["systems"][system]["system"], "done": done, "status": status,
                         "publication": publication(receipt, worker["state"], entries, results)})
        active = any(worker["state"] in ("running", "launching", "pulled") for worker in workers.values())
        batches.append({"id": batch, "phase": phase, "started": manifest["started_at"], "settings": settings,
                        "steps": steps, "active": active, "workers": rows})
    batches.sort(key=lambda batch: (batch["active"], batch["started"]), reverse=True)
    return {"checked": dt.datetime.now(dt.UTC).isoformat(timespec="seconds"), "batches": batches}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--live", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    report = snapshot(args.runs, import_results.State(args.state), args.live)
    args.out.write_text(json.dumps(report) + "\n")


if __name__ == "__main__":
    main()
