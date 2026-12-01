"""Run the paper's 8-verb scaling microbenchmark (microbench.verbs) on one system
under leaderboard server lifecycle, recovery journal, and provenance rules.

From the repository root:
    python -m leaderboard.verbs <system> --scale 1 --machine <label>
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import re
import secrets
import shutil
import signal
import statistics
import subprocess
import sys
from pathlib import Path

from leaderboard import aws_worker
from leaderboard import runtime
from leaderboard import run_macro
from leaderboard.child import run_engine
from leaderboard.connector import child_environment, connector_names, load_connector, load_system, system_dir
from leaderboard.runtime import RunError, scrub
from leaderboard.validation import BOARD, MACHINE_RE, engine_problems, parse_day
from leaderboard.validate_macro import (
    ATTEMPT_RE as RUN_ID_RE,
    ExecutionProfile,
    EXECUTION_PROFILES,
    HASHLESS_SOURCE,
    HEX,
    RUN_PHASES,
    SECRET_KEY,
    SECRET_VALUE,
    catalog,
    system_meta,
)
from microbench.verbs.grid import AXES, BASE, VERBS, points_for_run

DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
SHA40_RE = HEX[40]
SHA64_RE = HEX[64]

ROOT = BOARD.parent
VERB_RUNS = runtime.RUNS / "verbs"
VERBS_SUITE = "verbs-1"
VERBS_RE = re.compile(r"[a-z0-9_]+/verbs/\d{8}/bb_[0-9a-f]{8}\.json")
LANE_FILE = "lane.json"
STORAGE_SCOPES = ("database", "server", "project")
# Exact 21 paper (verb, condition) pairs matching APPENDIX in plot_micro_tradeoff.py (excludes delete:live).
PAPER_AXIS_KEYS: tuple[tuple[str, str], ...] = (
    ("branch", "scale"), ("branch", "age"), ("branch", "live"),
    ("commit", "rows"), ("commit", "scale"),
    ("diff", "rows"), ("diff", "scale"),
    ("merge", "rows"), ("merge", "scale"), ("merge", "conflict"),
    ("rebase", "rows"), ("rebase", "commits"), ("rebase", "scale"),
    ("reset", "distance"), ("reset", "scale"),
    ("revert", "rows"), ("revert", "scale"),
    ("delete", "scale"), ("delete", "commits"), ("delete", "written"), ("delete", "parallel"),
)
_AXES_BY_KEY = {(axis.verb, axis.name): axis for axis in AXES}
PAPER_AXES = tuple(_AXES_BY_KEY[key] for key in PAPER_AXIS_KEYS)
PAPER_AXIS_IDS = frozenset(axis.key for axis in PAPER_AXES)


def _is_paper_point(point: object) -> bool:
    if not isinstance(point, dict):
        return False
    pid = point.get("id")
    if not isinstance(pid, str) or pid == "control":
        return False
    return pid.partition("=")[0] in PAPER_AXIS_IDS
def _scrub_deep(value):
    if isinstance(value, str):
        return scrub(value)
    if isinstance(value, list):
        return [_scrub_deep(v) for v in value]
    if isinstance(value, dict):
        return {
            str(k): ("[REDACTED]" if SECRET_KEY.search(str(k)) and v not in ("", None, False) else _scrub_deep(v))
            for k, v in value.items()
        }
    return value


def _has_secret(value) -> bool:
    if isinstance(value, str):
        return bool(SECRET_VALUE.search(value)) or scrub(value) != value
    if isinstance(value, list):
        return any(_has_secret(v) for v in value)
    if isinstance(value, dict):
        for k, v in value.items():
            if SECRET_KEY.search(str(k)) and v not in ("", None, False, "[REDACTED]"):
                return True
            if _has_secret(v):
                return True
    return False


def _terminate_verbs_child(proc: subprocess.Popen, grace_sec: float = 5.0) -> None:
    aws_worker._terminate_process_group(proc, grace_sec=grace_sec)


def launch_verbs_child(
    cmd: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    timeout: float | None = None,
) -> subprocess.CompletedProcess:
    proc = subprocess.Popen(
        cmd,
        cwd=cwd,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        start_new_session=True,
    )
    try:
        out, _ = proc.communicate(timeout=timeout)
        if aws_worker._pgid_alive(proc.pid):
            _terminate_verbs_child(proc)
        return subprocess.CompletedProcess(cmd, proc.returncode, stdout=out, stderr="")
    except subprocess.TimeoutExpired:
        _terminate_verbs_child(proc)
        try:
            out, _ = proc.communicate(timeout=5)
        except Exception:
            out = ""
        raise subprocess.TimeoutExpired(cmd, timeout or 0.0, output=out)
    except BaseException:
        _terminate_verbs_child(proc)
        raise


def _normalize_storage_scope(value: object) -> str | None:
    return value if isinstance(value, str) and value in STORAGE_SCOPES else None


def run_child(argv: list[str]) -> int:
    """The child: provision the run's database, run the engine's verb grid on it
    (its files are named after the system key), delete it."""
    from microbench.verbs import driver

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--system", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--outdir")
    args, engine_argv = parser.parse_known_args(argv)
    if args.outdir is not None:
        engine_argv = ["--outdir", args.outdir, *engine_argv]

    def measure(target, _display_name):
        scope = _normalize_storage_scope(getattr(target.suite_type, "STORAGE_SCOPE", None))
        if args.outdir is not None:
            outdir = Path(args.outdir)
            outdir.mkdir(parents=True, exist_ok=True)
            (outdir / LANE_FILE).write_text(json.dumps({"storage_scope": scope}))
        return driver.run(engine_argv, target=target, system_name=args.system)

    run_engine(args.system, args.database, measure)
    return 0


def _is_finite_num(val) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def _is_finite_nonneg(val) -> bool:
    return _is_finite_num(val) and val >= 0


def classify_verbs_stats(
    raw_stats: dict | None,
    *,
    expected_point_ids: list[str],
    exit_code: int,
    timed_out: bool = False,
    scale: int | None = None,
    native_only: bool | None = None,
    reps: int | None = None,
    warmup: int | None = None,
) -> dict:
    reasons: list[str] = []
    if timed_out:
        reasons.append("verb scaling child exceeded deadline")
    if exit_code != 0:
        reasons.append(f"child exited with code {exit_code}")
    if not expected_point_ids:
        reasons.append("expected_points must be a non-empty list of grid point IDs")
    if not isinstance(raw_stats, dict):
        reasons.append("missing or unreadable stats JSON")
        return {"status": "failed" if (timed_out or exit_code != 0) else "unverified", "reasons": reasons}
    if raw_stats.get("status") != "completed":
        reasons.append(f"stats.status is {raw_stats.get('status')!r}, expected 'completed'")
    if scale is not None and "scale" in raw_stats and raw_stats.get("scale") != scale:
        reasons.append(f"stats.scale is {raw_stats.get('scale')!r}, expected {scale!r}")
    if native_only is not None and "native_only" in raw_stats and raw_stats.get("native_only") is not native_only:
        reasons.append(f"stats.native_only is {raw_stats.get('native_only')!r}, expected {native_only!r}")
    if reps is not None and "reps" in raw_stats and raw_stats.get("reps") != reps:
        reasons.append(f"stats.reps is {raw_stats.get('reps')!r}, expected {reps!r}")
    if warmup is not None and "warmup" in raw_stats and raw_stats.get("warmup") != warmup:
        reasons.append(f"stats.warmup is {raw_stats.get('warmup')!r}, expected {warmup!r}")
    setup = raw_stats.get("setup")
    setup_storage_bytes = (
        setup.get("storage_bytes")
        if isinstance(setup, dict) and "storage_bytes" in setup
        else raw_stats.get("setup_storage_bytes")
    )
    points = raw_stats.get("points")
    has_point_failure = False
    allowed_ids = {"control", *expected_point_ids}
    if not isinstance(points, list) or not points:
        reasons.append("stats.points must be a non-empty list")
    else:
        by_id: dict[str, dict] = {}
        for idx, pt in enumerate(points):
            if not isinstance(pt, dict) or not isinstance(pt.get("id"), str):
                reasons.append(f"stats.points[{idx}] is not a valid point object")
                continue
            pid = pt["id"]
            if pid in by_id:
                reasons.append(f"duplicate point {pid!r} in stats.points")
                continue
            if pid not in allowed_ids:
                reasons.append(f"unexpected point {pid!r} in stats.points")
                continue
            by_id[pid] = pt
            st = pt.get("status")
            failed_reps = pt.get("failed", 0)
            if st not in ("ok", "unsupported", "failed", "crashed", "timed_out"):
                has_point_failure = True
                reasons.append(f"point {pid} had status {st!r}")
            elif st in ("failed", "crashed", "timed_out"):
                if not isinstance(failed_reps, int) or isinstance(failed_reps, bool) or failed_reps < 0:
                    reasons.append(f"point {pid} failed count must be a non-negative integer")
                pt_errors = pt.get("errors")
                if pt_errors is not None and (not isinstance(pt_errors, list) or not all(isinstance(e, str) for e in pt_errors)):
                    reasons.append(f"point {pid} errors must be a list of strings")
                lat = pt.get("latency")
                if lat is not None:
                    if not isinstance(lat, dict):
                        reasons.append(f"point {pid} latency must be an object")
                    else:
                        if "n" in lat and (not isinstance(lat["n"], int) or isinstance(lat["n"], bool) or lat["n"] < 0):
                            reasons.append(f"point {pid} latency.n must be a non-negative integer")
                        for qk in ("min", "p10", "p50", "p90", "max", "mean"):
                            if qk in lat and not _is_finite_nonneg(lat[qk]):
                                reasons.append(f"point {pid} latency.{qk} must be a finite non-negative number")
                        if all(qk in lat and _is_finite_nonneg(lat[qk]) for qk in ("min", "p10", "p50", "p90", "max")):
                            if not (lat["min"] <= lat["p10"] <= lat["p50"] <= lat["p90"] <= lat["max"]):
                                reasons.append(f"point {pid} latency quantiles are out of order")
            elif not isinstance(failed_reps, int) or isinstance(failed_reps, bool) or failed_reps != 0:
                has_point_failure = True
                reasons.append(f"point {pid} had {failed_reps} failed repetition(s)")
            elif st == "ok" and pid != "control":
                lat = pt.get("latency")
                lat_ok = False
                n_val = lat.get("n") if isinstance(lat, dict) else None
                if not isinstance(lat, dict) or not isinstance(n_val, int) or isinstance(n_val, bool) or n_val <= 0:
                    reasons.append(f"point {pid} recorded no timed latencies")
                else:
                    lat_bad = False
                    if reps is not None and n_val != reps:
                        reasons.append(f"point {pid} latency.n is {n_val}, expected {reps}")
                        lat_bad = True
                    if not _is_finite_nonneg(lat.get("p50")):
                        reasons.append(f"point {pid} latency.p50 must be a finite non-negative number")
                        lat_bad = True
                    for qk in ("min", "p10", "p50", "p90", "max"):
                        if qk in lat and not _is_finite_nonneg(lat[qk]):
                            reasons.append(f"point {pid} latency.{qk} must be a finite non-negative number")
                            lat_bad = True
                    if all(qk in lat and _is_finite_nonneg(lat[qk]) for qk in ("min", "p10", "p50", "p90", "max")):
                        if not (lat["min"] <= lat["p10"] <= lat["p50"] <= lat["p90"] <= lat["max"]):
                            reasons.append(f"point {pid} latency quantiles are out of order")
                            lat_bad = True
                    lat_ok = not lat_bad
                pt_reps = pt.get("reps")
                reps_valid = False
                if pt_reps is not None:
                    if not isinstance(pt_reps, list) or not pt_reps or (reps is not None and len(pt_reps) != reps):
                        reasons.append(f"point {pid} reps list must have {reps} timed entries")
                    else:
                        reps_valid = True
                        for r_idx, rep in enumerate(pt_reps):
                            if (
                                not isinstance(rep, dict)
                                or ("timed" in rep and rep["timed"] is not True)
                                or rep.get("status") != "OK"
                                or "latency" not in rep
                                or not _is_finite_nonneg(rep["latency"])
                            ):
                                reasons.append(f"point {pid} rep[{r_idx}] is invalid")
                                reps_valid = False
                                break
                            if "per_delete" in rep:
                                pd = rep["per_delete"]
                                if not isinstance(pd, list) or not pd or not all(_is_finite_nonneg(x) for x in pd):
                                    reasons.append(f"point {pid} rep[{r_idx}].per_delete must be a non-empty list of finite non-negative floats")
                                    reps_valid = False
                                    break
                        if reps_valid and lat_ok:
                            rep_median = statistics.median([r["latency"] for r in pt_reps])
                            if not math.isclose(lat["p50"], rep_median, rel_tol=1e-3, abs_tol=1e-5):
                                reasons.append(f"point {pid} latency.p50 {lat['p50']} disagrees with reps median {rep_median}")
                pt_storage = pt.get("storage")
                if pt_storage is not None:
                    if not isinstance(pt_storage, dict):
                        reasons.append(f"point {pid} storage must be an object")
                    elif pt_storage:
                        if not _is_finite_nonneg(setup_storage_bytes):
                            reasons.append(f"point {pid} records storage without setup storage_bytes")
                        st_n = pt_storage.get("n")
                        st_ok = True
                        if not isinstance(st_n, int) or isinstance(st_n, bool) or st_n <= 0:
                            reasons.append(f"point {pid} storage.n must be a positive integer")
                            st_ok = False
                        if not _is_finite_num(pt_storage.get("p50")):
                            reasons.append(f"point {pid} storage.p50 must be a finite number")
                            st_ok = False
                        for qk in ("min", "p10", "p50", "p90", "max"):
                            if qk in pt_storage and not _is_finite_num(pt_storage[qk]):
                                reasons.append(f"point {pid} storage.{qk} must be a finite number")
                                st_ok = False
                        if all(qk in pt_storage and _is_finite_num(pt_storage[qk]) for qk in ("min", "p10", "p50", "p90", "max")):
                            if not (pt_storage["min"] <= pt_storage["p10"] <= pt_storage["p50"] <= pt_storage["p90"] <= pt_storage["max"]):
                                reasons.append(f"point {pid} storage quantiles are out of order")
                                st_ok = False
                        if pt_reps is not None and reps_valid and st_ok:
                            deltas = [
                                r["storage_delta"] if "storage_delta" in r else r["disk_delta_bytes"]
                                for r in pt_reps
                                if "storage_delta" in r or "disk_delta_bytes" in r
                            ]
                            if not deltas or len(deltas) != st_n or not all(_is_finite_num(d) for d in deltas):
                                reasons.append(f"point {pid} reps storage deltas do not match storage.n")
                            else:
                                storage_median = statistics.median(deltas)
                                if not math.isclose(pt_storage["p50"], storage_median, rel_tol=1e-3, abs_tol=1.0):
                                    reasons.append(f"point {pid} storage.p50 {pt_storage['p50']} disagrees with reps median {storage_median}")
        missing = [pid for pid in expected_point_ids if pid not in by_id]
        if missing:
            reasons.append(f"missing {len(missing)} expected grid point(s): {', '.join(missing[:5])}")
    if not reasons:
        return {"status": "verified", "reasons": []}
    status = "failed" if (timed_out or exit_code != 0 or has_point_failure) else "unverified"
    return {"status": status, "reasons": reasons}


def run(
    system: str,
    scale: int,
    machine: str,
    out: Path,
    *,
    verbs: list[str] | None = None,
    axes: list[str] | None = None,
    reps: int = 10,
    warmup: int = 3,
    deadline_min: float = 180.0,
    allow_hosted: bool = False,
    native_only: bool = False,
) -> int:
    if not MACHINE_RE.fullmatch(machine or ""):
        raise RunError(f"machine label {machine!r} must match {MACHINE_RE.pattern}")
    if scale < 1:
        raise RunError("--scale must be a positive integer")
    if reps < 1:
        raise RunError("--reps must be a positive integer")
    if warmup < 0:
        raise RunError("--warmup must be a non-negative integer")
    if deadline_min <= 0:
        raise RunError("--deadline-min must be positive")
    if not native_only and os.environ.get("DBFORK_NATIVE_ONLY"):
        raise RunError("DBFORK_NATIVE_ONLY is set in the environment; unset it or pass --native-only")
    for v in verbs or ():
        if v not in VERBS:
            raise RunError(f"unknown verb {v!r}; choose from {', '.join(VERBS)}")
    if verbs and len(set(verbs)) != len(verbs):
        raise RunError("duplicate verb in --verbs")
    valid_axes = {a.name for a in AXES} | {a.key for a in AXES}
    for a in axes or ():
        if a not in valid_axes:
            raise RunError(f"unknown axis {a!r}")
    if axes and len(set(axes)) != len(axes):
        raise RunError("duplicate axis in --axes")
    expected_point_ids = [pt.id for pt in points_for_run(scale, verbs, axes)]
    if not expected_point_ids:
        raise RunError("no grid points selected for this scale, verbs, and axes")
    server, sysdir = load_connector(system), system_dir(system)
    meta = load_system(system)
    is_hosted = meta["hosted"] == "yes"
    if is_hosted and not allow_hosted:
        raise RunError("pass --allow-hosted to run verb scaling against a hosted system")
    if is_hosted:
        missing_keys = [key for key in meta["credentials"] if not os.environ.get(key)]
        if missing_keys:
            raise RunError(f"{system} requires {', '.join(missing_keys)} in the environment")
        if server.needs_psql and shutil.which("psql") is None:
            raise RunError("psql is not on PATH")
    snapshot = runtime.source_snapshot(run_macro.CODE_PATHS)
    if snapshot["status"].strip():
        raise RunError("the working tree has uncommitted changes; commit them first")
    if not is_hosted:
        if run_macro.port_answers(server.scope()):
            raise RunError(f"a server already answers on {server.scope()['host']}:{server.scope()['port']}; stop it first")
        if run_macro.pid_alive(system):
            raise RunError(f"{run_macro.pid_file(system)} names a live process this runner did not start")

    run_id = f"bb_{secrets.token_hex(4)}"
    outdir = VERB_RUNS / run_id
    outdir.mkdir(parents=True, exist_ok=True)
    started = dt.datetime.now(dt.UTC)
    env = run_macro.environment()
    child_env = child_environment(
        meta, server, PYTHON=sys.executable, DBFORK_STATE_DIR=str(runtime.RUNS),
        **({"DBFORK_NATIVE_ONLY": "1"} if native_only else {}),
    )
    started_here = False
    stop_status = "not_started"
    cleanup = {"status": "not_run", "detail": "run did not reach cleanup"}
    timed_out = False
    proc_rc = -1
    proc_out = ""
    with runtime.catch_sigterm():
        try:
            try:
                if is_hosted:
                    server.preflight()
                else:
                    try:
                        runtime.start_server(sysdir, child_env)
                    finally:
                        started_here = run_macro.pid_file(system).exists()
                    if server.needs_psql and shutil.which("psql") is None:
                        raise RunError("psql is not on PATH")
                version = server.version()
                if (leftover := run_macro.verified_cleanup(system, server))["status"] != "verified":
                    raise RunError(f"cannot delete what an earlier run left behind: {leftover['detail']}")
                if hasattr(server, "capture_prev_method"):
                    server.capture_prev_method()
                run_macro.write_journal(system, {"run_id": run_id, "name": run_id, "scope": server.scope()})
                cmd = [
                    sys.executable, "-m", "leaderboard.verbs", "--child-runner",
                    "--system", system,
                    "--database", run_id,
                    "--scale", str(scale),
                    "--outdir", str(outdir),
                    "--reps", str(reps),
                    "--warmup", str(warmup),
                ]
                if verbs:
                    cmd.extend(["--verbs", ",".join(verbs)])
                if axes:
                    cmd.extend(["--axes", ",".join(axes)])
                try:
                    proc = launch_verbs_child(cmd, cwd=ROOT, env=child_env, timeout=deadline_min * 60.0)
                    proc_rc = proc.returncode
                    proc_out = proc.stdout or ""
                except subprocess.TimeoutExpired as exc:
                    timed_out = True
                    proc_rc = -signal.SIGALRM
                    proc_out = (exc.output if isinstance(exc.output, str) else (exc.output or b"").decode("utf-8", "replace"))
                finally:
                    cleanup = run_macro.verified_cleanup(system, server)
            finally:
                if started_here:
                    try:
                        with runtime.bounded(runtime.STOP_TIMEOUT, "server stop"):
                            stopped_ok = runtime.lifecycle(sysdir, "stop", child_env)
                        stop_status = (
                            "stopped"
                            if (stopped_ok and not run_macro.pid_alive(system) and not run_macro.port_answers(server.scope()))
                            else "failed"
                        )
                    except BaseException:
                        stop_status = "failed"
        except KeyboardInterrupt:
            raise
        (outdir / "verbs.log").write_text(scrub(proc_out))
        stats_file = outdir / f"micro_verbs_{system}_w{scale}_stats.json"
        raw_stats = None
        if stats_file.is_file():
            try:
                raw_stats = json.loads(stats_file.read_text())
            except (OSError, ValueError):
                raw_stats = None
        storage_scope = None
        lane_file = outdir / LANE_FILE
        if lane_file.is_file():
            try:
                lane_meta = json.loads(lane_file.read_text())
            except (OSError, ValueError):
                lane_meta = None
            if isinstance(lane_meta, dict):
                storage_scope = _normalize_storage_scope(lane_meta.get("storage_scope"))
        if storage_scope is None and isinstance(raw_stats, dict):
            storage_scope = _normalize_storage_scope(raw_stats.get("storage_scope"))
        outcome = classify_verbs_stats(
            raw_stats,
            expected_point_ids=expected_point_ids,
            exit_code=proc_rc,
            timed_out=timed_out,
            scale=scale,
            native_only=native_only,
            reps=reps,
            warmup=warmup,
        )
        prov = run_macro.provenance(snapshot, env)
        if prov.get("source", {}).get("changed_during_run"):
            outcome = {
                "status": "unverified",
                "reasons": [*outcome["reasons"], "tracked sources changed during the run"],
            }
        exec_profile = os.environ.get("DBFORK_EXECUTION_PROFILE") or "local_single_host"
        if exec_profile not in EXECUTION_PROFILES:
            raise RunError(f"invalid DBFORK_EXECUTION_PROFILE {exec_profile!r}")
        payload = {
            "suite": VERBS_SUITE,
            "run_id": run_id,
            "system": meta["system"],
            "scale": scale,
            "base": dict(BASE),
            "verbs": list(verbs) if verbs else list(VERBS),
            "axes": list(axes) if axes else None,
            "reps": reps,
            "warmup": warmup,
            "expected_points": expected_point_ids,
            "machine": machine,
            "execution_profile": exec_profile,
            "date": started.date().isoformat(),
            "started": started.isoformat(timespec="seconds"),
            "version": version,
            "native_only": native_only,
            "exit_code": proc_rc,
            "timed_out": timed_out,
            "outcome": outcome,
            "cleanup": cleanup,
            "server": {"started_here": started_here, "stop": stop_status},
            "storage_scope": storage_scope,
            "stats": _scrub_deep(raw_stats) if isinstance(raw_stats, dict) else None,
            **prov,
        }
        dest = run_macro.write_json(out / system / "verbs" / started.strftime("%Y%m%d") / f"{run_id}.json", payload)
        print(
            f"verbs {run_id}: {outcome['status']} (exit {proc_rc}, cleanup {cleanup['status']}, stop {stop_status}); {dest}",
            flush=True,
        )
        expected_stop = "not_started" if is_hosted else "stopped"
        return 0 if (
            proc_rc == 0
            and not timed_out
            and outcome["status"] == "verified"
            and cleanup["status"] == "verified"
            and stop_status == expected_stop
        ) else 1


def hashless(data: dict) -> bool:
    """Whether a verbs record is the digest-free one the BranchBench2 workflow writes:
    it names its run phase and carries no digest and no outcome."""
    return "phase" in data


def validate_verbs(path: Path, board: Path = BOARD, systems: dict[str, dict] | None = None) -> list[str]:
    """Return every schema, provenance, cleanup, or completeness problem on a verbs record.
    ``systems`` replaces the installed engine's catalog as the source of system metadata."""
    problems: list[str] = []
    resolved_board = board.resolve()
    for part in [path, *path.parents]:
        if part == board or part == resolved_board:
            break
        if part.is_symlink():
            return [f"{path}: reached through symlink {part}"]
    try:
        resolved = path.resolve()
        rel = resolved.relative_to(resolved_board)
    except ValueError:
        return [f"{path}: not inside {resolved_board}"]
    board = resolved_board
    if not VERBS_RE.fullmatch(rel.as_posix()):
        return [f"{rel.as_posix()}: path must match <system>/verbs/<YYYYMMDD>/bb_<id>.json"]
    system_key, _, day_dir, filename = rel.parts
    if system_key not in catalog(systems):
        return [f"{rel.as_posix()}: unknown system {system_key!r}"]
    try:
        meta = system_meta(system_key, systems)
        data = json.loads(resolved.read_text())
    except (OSError, ValueError) as exc:
        return [f"{rel.as_posix()}: unreadable JSON: {exc}"]
    if not isinstance(data, dict):
        return [f"{rel.as_posix()}: top-level value must be a JSON object"]
    if _has_secret(data):
        problems.append("record contains unscrubbed secret material")
    if data.get("suite") != VERBS_SUITE:
        problems.append(f"suite must be {VERBS_SUITE!r}")
    if not isinstance(data.get("run_id"), str) or not RUN_ID_RE.fullmatch(data["run_id"]) or f"{data['run_id']}.json" != filename:
        problems.append("run_id does not match filename")
    if data.get("system") != meta.get("system"):
        problems.append(f"system must match {meta.get('system')!r}")
    scale = data.get("scale")
    if not isinstance(scale, int) or isinstance(scale, bool) or scale < 1:
        problems.append("scale must be a positive integer")
    reps = data.get("reps")
    if not isinstance(reps, int) or isinstance(reps, bool) or reps < 1:
        problems.append("reps must be a positive integer")
    warmup = data.get("warmup")
    if not isinstance(warmup, int) or isinstance(warmup, bool) or warmup < 0:
        problems.append("warmup must be a non-negative integer")
    exec_profile = data.get("execution_profile", "local_single_host")
    if not isinstance(exec_profile, str) or exec_profile not in EXECUTION_PROFILES:
        problems.append(f"execution_profile must be one of {sorted(EXECUTION_PROFILES)}")
    if not isinstance(data.get("machine"), str) or not MACHINE_RE.fullmatch(data["machine"]):
        problems.append("invalid machine label")
    if not isinstance(data.get("date"), str) or not DATE_RE.fullmatch(data["date"]) or data["date"].replace("-", "") != day_dir:
        problems.append("date does not match folder YYYYMMDD")
    if not isinstance(data.get("version"), str) or not data["version"].strip():
        problems.append("version must be a non-empty string")
    if not isinstance(data.get("python"), str) or not data["python"].strip():
        problems.append("python must be a non-empty string")
    if not isinstance(data.get("native_only"), bool):
        problems.append("native_only must be a boolean")
    if "storage_scope" in data:
        raw_scope = data["storage_scope"]
        if raw_scope is not None and (not isinstance(raw_scope, str) or raw_scope not in STORAGE_SCOPES):
            problems.append(f"storage_scope must be null or one of {STORAGE_SCOPES}")
    stats_obj = data.get("stats")
    if isinstance(stats_obj, dict) and "storage_scope" in stats_obj:
        raw_stats_scope = stats_obj["storage_scope"]
        if raw_stats_scope is not None and (not isinstance(raw_stats_scope, str) or raw_stats_scope not in STORAGE_SCOPES):
            problems.append(f"stats.storage_scope must be null or one of {STORAGE_SCOPES}")
    if (
        isinstance(stats_obj, dict)
        and _normalize_storage_scope(data.get("storage_scope")) is not None
        and _normalize_storage_scope(stats_obj.get("storage_scope")) is not None
        and data["storage_scope"] != stats_obj["storage_scope"]
    ):
        problems.append("storage_scope disagrees with stats.storage_scope")
    if data.get("exit_code") != 0 or data.get("timed_out") is True:
        problems.append("child process did not exit cleanly")
    cleanup = data.get("cleanup")
    if not isinstance(cleanup, dict) or cleanup.get("status") != "verified":
        problems.append("cleanup.status must be 'verified'")
    server = data.get("server")
    is_hosted = meta.get("hosted") == "yes"
    expected_stop = "not_started" if is_hosted else "stopped"
    if not isinstance(server, dict) or server.get("stop") != expected_stop or server.get("started_here") is not (not is_hosted):
        problems.append(f"server lifecycle must have started_here={not is_hosted} and stop={expected_stop!r}")
    source = data.get("source")
    derived = hashless(data)
    clean = (
        isinstance(source, dict)
        and isinstance(source.get("commit"), str)
        and bool(SHA40_RE.fullmatch(source["commit"]))
        and source.get("dirty") is False
        and source.get("changed_during_run") is False
    )
    if derived:
        if data["phase"] not in RUN_PHASES:
            problems.append(f"phase must be one of {RUN_PHASES}")
        if "outcome" in data or "lock_sha256" in data:
            problems.append("a record with a phase carries no outcome and no lock_sha256")
        if not clean or set(source) != set(HASHLESS_SOURCE):
            problems.append("source must hold exactly a clean commit, dirty and changed_during_run")
        elif isinstance(data.get("engine"), dict) and source["commit"] != data["engine"].get("commit"):
            problems.append("source.commit differs from engine.commit; the engine repository is the producer")
    elif (
        not clean
        or not isinstance(source.get("source_sha256"), str)
        or not SHA64_RE.fullmatch(source["source_sha256"])
        or not isinstance(data.get("lock_sha256"), str)
        or not SHA64_RE.fullmatch(data["lock_sha256"])
    ):
        problems.append("source provenance must be clean and unchanged during the run")
    problems += engine_problems(data.get("engine"))
    verbs_sel = data.get("verbs")
    axes_sel = data.get("axes")
    valid_axes = {a.name for a in AXES} | {a.key for a in AXES}
    verbs_ok = (
        isinstance(verbs_sel, list)
        and bool(verbs_sel)
        and all(isinstance(v, str) and v in VERBS for v in verbs_sel)
        and len(set(verbs_sel)) == len(verbs_sel)
    )
    if not verbs_ok:
        problems.append("verbs must be a non-empty list of valid verb names without duplicates")
    axes_ok = "axes" in data and (
        axes_sel is None
        or (
            isinstance(axes_sel, list)
            and bool(axes_sel)
            and all(isinstance(a, str) and a in valid_axes for a in axes_sel)
            and len(set(axes_sel)) == len(axes_sel)
        )
    )
    if not axes_ok:
        problems.append("axes must be null or a non-empty list of valid axis names without duplicates")
    expected_pts = (
        [pt.id for pt in points_for_run(scale, verbs_sel, axes_sel)]
        if isinstance(scale, int) and not isinstance(scale, bool) and scale >= 1 and verbs_ok and axes_ok
        else []
    )
    if not expected_pts:
        problems.append("selected scale, verbs, and axes produce an empty grid")
    if "expected_points" in data and data.get("expected_points") != expected_pts:
        problems.append("expected_points does not match selected scale, verbs, and axes")
    check = classify_verbs_stats(
        data.get("stats") if isinstance(data.get("stats"), dict) else None,
        expected_point_ids=expected_pts,
        exit_code=int(data.get("exit_code", -1)) if isinstance(data.get("exit_code"), int) else -1,
        timed_out=bool(data.get("timed_out", False)),
        scale=scale if isinstance(scale, int) and not isinstance(scale, bool) else None,
        native_only=data.get("native_only") if isinstance(data.get("native_only"), bool) else None,
        reps=reps if isinstance(reps, int) and not isinstance(reps, bool) else None,
        warmup=warmup if isinstance(warmup, int) and not isinstance(warmup, bool) else None,
    )
    outcome = data.get("outcome")
    declared = derived or (isinstance(outcome, dict) and outcome.get("status") == "verified")
    if not declared or check["status"] != "verified":
        problems.append("; ".join(check["reasons"] or ["outcome is not verified"]))
    return problems


def verbs_candidates(board: Path = BOARD, sources: set[str] | None = None,
                     systems: dict[str, dict] | None = None) -> tuple[list[tuple[tuple, tuple, dict]], list[dict]]:
    """Every valid verbs record of a board as (comparable slot, age order, page entry),
    and the invalid records with their reasons."""
    board = board.resolve()
    known = catalog(systems)
    candidates: list[Path] = []
    for sysdir in sorted(board.iterdir()):
        if not sysdir.is_dir() or sysdir.is_symlink() or sysdir.name not in known:
            continue
        verbs_dir = sysdir / "verbs"
        if not verbs_dir.is_dir() or verbs_dir.is_symlink():
            continue
        for day_dir in sorted(verbs_dir.iterdir()):
            if not day_dir.is_dir() or day_dir.is_symlink():
                continue
            for file in sorted(day_dir.glob("*.json")):
                rel = file.relative_to(board).as_posix()
                if sources is not None and rel not in sources:
                    continue
                candidates.append(file)
    found: list[tuple[tuple, tuple, dict]] = []
    excluded: list[dict] = []
    for path in candidates:
        rel = path.relative_to(board).as_posix()
        problems = validate_verbs(path, board, systems)
        if problems:
            excluded.append({"source": rel, "reason": "; ".join(problems)})
            continue
        data = json.loads(path.read_text())
        slot = (
            data["system"],
            data["version"],
            int(data["scale"]),
            data["machine"],
            str(data.get("execution_profile") or "local_single_host"),
            json.dumps(data.get("environment"), sort_keys=True),
            bool(data.get("native_only", False)),
            tuple(data["verbs"]),
            tuple(data.get("axes") or ()),
            int(data["reps"]),
            int(data["warmup"]),
            str(data.get("phase") or ""),
        )
        # Candidates are read in path order, so the path breaks a tie the way the read order did.
        sort_key = (str(data.get("started") or data["date"]), str(data["date"]), rel)
        stats = data.get("stats") if isinstance(data.get("stats"), dict) else {}
        setup = stats.get("setup") if isinstance(stats.get("setup"), dict) else {}
        scope = _normalize_storage_scope(data.get("storage_scope"))
        if scope is None:
            scope = _normalize_storage_scope(stats.get("storage_scope"))
        meta = system_meta(path.parts[-4], systems)
        derived = hashless(data)
        found.append((slot, sort_key, {
            "source": rel,
            "run_id": data["run_id"],
            "system": data["system"],
            "hosted": meta.get("hosted", "no"),
            "tags": list(meta.get("tags", [])),
            "environment": data.get("environment"),
            "scale": data["scale"],
            "verbs": data["verbs"],
            "axes": data.get("axes"),
            "reps": int(data["reps"]),
            "warmup": int(data["warmup"]),
            "machine": data["machine"],
            "execution_profile": str(data.get("execution_profile") or "local_single_host"),
            "commit": data["source"]["commit"],
            **({"phase": data["phase"]} if derived else {"lock_sha256": data["lock_sha256"]}),
            "python": data["python"],
            "engine_commit": data["engine"]["commit"],
            "date": data["date"],
            "started": data.get("started"),
            "version": data["version"],
            "native_only": data["native_only"],
            # validate_verbs accepts a record only when its stats classify as verified.
            "outcome": {"status": "verified", "reasons": []} if derived else data["outcome"],
            "setup_storage_bytes": setup.get("storage_bytes"),
            "storage_scope": scope,
            "points": [pt for pt in stats.get("points", []) if _is_paper_point(pt)],
        }))
    return found, excluded


def newest_per_slot(candidates: list[tuple[tuple, tuple, dict]]) -> list[dict]:
    """The newest page entry of each comparable slot, in slot order."""
    newest: dict[tuple, tuple[tuple, dict]] = {}
    for slot, sort_key, entry in candidates:
        if slot not in newest or sort_key > newest[slot][0]:
            newest[slot] = (sort_key, entry)
    return [newest[slot][1] for slot in sorted(newest)]


def build_verbs(board: Path = BOARD, sources: set[str] | None = None,
                systems: dict[str, dict] | None = None) -> tuple[list[dict], list[dict]]:
    """Validate and select the newest verbs scaling record per comparable cohort."""
    candidates, excluded = verbs_candidates(board, sources, systems)
    return newest_per_slot(candidates), excluded


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--child-runner" in argv:
        argv.remove("--child-runner")
        return run_child(argv)
    parser = argparse.ArgumentParser(description="Run the 8-verb scaling microbenchmark on one system.")
    parser.add_argument("system", choices=connector_names())
    parser.add_argument("--scale", type=int, default=1, help="CH-benCHmark warehouse scale W (default: 1)")
    parser.add_argument("--machine", default=os.environ.get("machine"), help="machine label; defaults to $machine")
    parser.add_argument("--out", type=Path, default=BOARD, help="directory that receives <system>/verbs/")
    parser.add_argument("--verbs", help="comma-separated subset of verbs (default: all 8)")
    parser.add_argument("--axes", help="comma-separated subset of axes (default: all)")
    parser.add_argument("--reps", type=int, default=10, help="timed repetitions per grid point (default: 10)")
    parser.add_argument("--warmup", type=int, default=3, help="untimed warm-up repetitions per grid point (default: 3)")
    parser.add_argument("--deadline-min", type=float, default=180.0, help="child process deadline in minutes (default: 180)")
    parser.add_argument("--allow-hosted", action="store_true", help="allow running against a hosted system")
    parser.add_argument("--native-only", action="store_true", help="run with DBFORK_NATIVE_ONLY=1")
    args = parser.parse_args(argv)
    verbs = [v.strip() for v in args.verbs.split(",") if v.strip()] if args.verbs else None
    axes = [a.strip() for a in args.axes.split(",") if a.strip()] if args.axes else None
    try:
        return run(
            args.system,
            args.scale,
            args.machine,
            args.out,
            verbs=verbs,
            axes=axes,
            reps=args.reps,
            warmup=args.warmup,
            deadline_min=args.deadline_min,
            allow_hosted=args.allow_hosted,
            native_only=args.native_only,
        )
    except RunError as e:
        print(f"verbs run failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
