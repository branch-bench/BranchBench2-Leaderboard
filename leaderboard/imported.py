"""Imported engine summaries for the local Macrobenchmark heatmap.

An archive is a folder of macrobenchmark summaries that the engine wrote on its
own, at <board>/archive/macro/<archive>/<backend>/<run>_e2e_stats.json. No
leaderboard runner made these runs. The engine does not record the hardware, the
database version, its own revision or a cleanup verdict, so an archive has none,
and nothing here adds one. The heatmap preview uses the recorded elapsed time
and correctness checks without using the runs for official results.

When a sibling Parquet trace (<run>.parquet) is present next to the summary,
worker_time is computed from it under the paper's Figure 5 rules. Parquet traces
are never copied to the generated site.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from leaderboard.connector import system_catalog
from leaderboard.validation import BOARD
from leaderboard.validate_macro import SCENARIOS, counter, credentials, evidence_problems, evidence_summary, non_finite, seconds

ARCHIVE_RE = re.compile(r"archive/macro/[A-Za-z0-9][A-Za-z0-9._-]*/[a-z0-9_]+/[A-Za-z0-9][A-Za-z0-9._-]*_e2e_stats\.json")
# Why no imported run can be a leaderboard result, whatever its summary holds.
NO_PROVENANCE = ("the run did not go through the leaderboard runner: its hardware, database version, "
                 "engine revision and cleanup verdict are not recorded")
WORKER_TIME_COLUMNS = ("op_name", "label", "latency")
BRANCH_OP_NAMES = frozenset({
    "BRANCH", "CONNECT", "COMMIT", "DIFF", "SCHEMA_DIFF",
    "MERGE", "REBASE", "RESET", "REVERT", "LOG", "DELETE",
})
EXCLUDED_OP_NAMES = frozenset({"EXEC", "API_RETRY_WAIT"})
SPINE_LABELS = frozenset({"spine", "spine_update"})
SPINE_IN_DATA_SCENARIOS = frozenset({"ops_agent"})


def parquet_worker_time(parquet_path: Path, scenario: str) -> dict[str, float] | None:
    """Compute Figure 5 worker-seconds from a sibling Parquet trace, or None when unavailable."""
    if parquet_path.is_symlink() or not parquet_path.is_file():
        return None
    try:
        pf = pq.ParquetFile(parquet_path)
        schema = pf.schema_arrow
        if any(column not in schema.names for column in WORKER_TIME_COLUMNS):
            return None
        latency_type = schema.field("latency").type
        if not (pa.types.is_floating(latency_type) or pa.types.is_integer(latency_type)):
            return None
        branch_sec = 0.0
        data_sec = 0.0
        spine_sec = 0.0
        include_spine_in_data = scenario in SPINE_IN_DATA_SCENARIOS
        for batch in pf.iter_batches(batch_size=65536, columns=list(WORKER_TIME_COLUMNS)):
            op_names = batch.column(0).to_pylist()
            labels = batch.column(1).to_pylist()
            latencies = batch.column(2).to_pylist()
            for op_name, label, latency in zip(op_names, labels, latencies):
                if not isinstance(op_name, str) or op_name in EXCLUDED_OP_NAMES:
                    continue
                if label == "invariant":
                    continue
                if latency is None:
                    continue
                if isinstance(latency, bool) or not isinstance(latency, (int, float)) or not math.isfinite(latency) or latency < 0:
                    return None
                if label in SPINE_LABELS:
                    spine_sec += latency
                    if include_spine_in_data and op_name not in BRANCH_OP_NAMES:
                        data_sec += latency
                    continue
                if op_name in BRANCH_OP_NAMES:
                    branch_sec += latency
                else:
                    data_sec += latency
    except (OSError, ValueError, TypeError, KeyError, pa.ArrowException):
        return None
    return {
        "branch_sec": round(branch_sec, 6),
        "data_sec": round(data_sec, 6),
        "total_sec": round(branch_sec + data_sec, 6),
        "spine_sec": round(spine_sec, 6),
    }


def summary_problems(raw) -> list[str]:
    """Why an engine summary cannot be listed. Empty means its run can be shown as recorded."""
    if not isinstance(raw, dict):
        return ["not a JSON object"]
    problems = []
    if not all(isinstance(raw.get(key), str) and raw[key].strip() for key in ("run_id", "backend", "status")):
        problems.append("run_id, backend and status must be non-empty strings")
    if raw.get("scenario") not in SCENARIOS:
        problems.append(f"unknown scenario {raw.get('scenario')!r}")
    if not seconds(raw.get("elapsed_sec")):
        problems.append("elapsed_sec is not a non-negative finite number")
    invariants = raw.get("invariants")
    if (not isinstance(invariants, dict) or not isinstance(invariants.get("results"), list)
            or not all(counter(invariants.get(key)) for key in ("checked", "passed", "failed", "not_applicable"))):
        problems.append("invariant summary is missing or malformed")
    problems += [f"{where} looks like a credential" for where in credentials(raw)]
    problems += [f"{where} is not a finite number" for where in non_finite(raw)]
    return problems


def build_archive(board: Path = BOARD) -> tuple[list[dict], list[dict]]:
    """Every listable run of every archive on the board, and the summaries that cannot be listed."""
    board = board.resolve()
    catalog = system_catalog()
    runs, excluded = [], []
    for path in sorted(board.glob("archive/macro/*/*/*_e2e_stats.json")):
        rel = path.relative_to(board).as_posix()
        # A symlink is never read and never listed, so the site has no file to copy for it.
        if not ARCHIVE_RE.fullmatch(rel) or any(part.is_symlink() for part in (path, *path.parents[:4])):
            continue
        try:
            raw = json.loads(path.read_text())
        except (OSError, ValueError) as error:
            excluded.append({"system": "archive", "source": rel, "reason": f"unreadable engine summary: {error}"})
            continue
        if problems := summary_problems(raw):
            excluded.append({"system": "archive", "source": rel, "reason": "invalid engine summary: " + "; ".join(problems)})
            continue
        evidence = evidence_summary(raw)
        parquet_path = path.with_name(path.name.removesuffix("_e2e_stats.json") + ".parquet")
        if (worker_time := parquet_worker_time(parquet_path, raw["scenario"])) is not None:
            evidence["worker_time"] = worker_time
        key = raw["backend"].lower()
        runs.append({
            "archive": path.parts[-3],
            "source": rel,
            "backend": raw["backend"],
            "folder": key if key in catalog else None,
            "system": catalog[key]["system"] if key in catalog else raw["backend"],
            "scenario": raw["scenario"],
            "elapsed_sec": raw["elapsed_sec"],
            "evidence": evidence,
            # The archive lacks runner verification, regardless of its recorded checks.
            "unverified": [NO_PROVENANCE, *evidence_problems(evidence)],
        })
    return runs, excluded
