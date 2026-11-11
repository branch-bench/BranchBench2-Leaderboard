"""Illustrative data for the local site only.

Until a hosted system has a connector and real runs, leaderboard/mock/<system>.json
holds sample numbers for it. This module is the only code that reads those files:
the local site build appends its rows, which the page shows like any other row, and
the production build never calls it. A system's first result file, even an error
record, retires its mock.

The generated demo cohorts exercise both suites on two fictional host configurations.
Their records are written only under .site/local/demo, never into benchmark inputs.
"""

from __future__ import annotations

import json
from pathlib import Path

from leaderboard.connector import load_system, system_identity
from leaderboard.validate_macro import SCENARIOS

DEMO_NOTE = "Illustrative UI data. Timings, outcomes, and hardware are not benchmark measurements."
DEMO_SYSTEMS = ("dolt_mysql", "dolt", "chronos", "matrixone", "seekdb", "ik_db", "file_copy")
DEMO_OPS = (
    ("BRANCH", "COMMIT", "DIFF", "DELETE"),
    ("BRANCH", "COMMIT", "MERGE", "REVERT", "REBASE", "DELETE"),
    ("BRANCH", "COMMIT", "MERGE", "DELETE"),
    ("BRANCH", "COMMIT", "REBASE", "DELETE"),
    ("COMMIT", "BRANCH", "DIFF", "RESET", "DELETE"),
    ("BRANCH", "COMMIT", "RESET", "REBASE", "MERGE", "DELETE"),
)


def entries(board: Path) -> list[dict]:
    """A row per mock whose system has no result file yet: its identity from
    system.json and the mock's numbers."""
    measured = {path.parts[-4] for path in board.glob("*/results/*/*.json")}
    return [{**system_identity(load_system(path.stem)), **json.loads(path.read_text())}
            for path in sorted((board / "mock").glob("*.json")) if path.stem not in measured]


def demo_attempt(identity: str, index: int, elapsed: float, state: str) -> dict:
    """A complete sidebar fixture, including deliberate non-success examples."""
    elapsed = 300.0 if state == "timed_out" else round(elapsed, 3)
    setup = round(1.2 + index * .45, 3)
    status = "incomplete" if state == "unsupported" else state
    unsupported = ("RESET" if index == 4 else "REBASE") if state == "unsupported" else None
    expected = 128 + index * 32
    succeeded = expected if state == "verified" else expected - 8 if state == "incomplete" else expected // 2
    checks = [{"name": name, "passed": not (state == "failed" and i == 2), "detail": "Illustrative check result."}
              for i, name in enumerate(("Branch isolation", "Expected database state", "Workflow invariant"))]
    branch_time = round(elapsed * (.3 + index % 3 * .2), 3)
    data_time = round(elapsed * (1.5 - index % 3 * .25), 3)
    counts = {op: {"ok": 16 + index * 4, "failed": 0, "unsupported": 0,
                   "ok_seconds": round(branch_time * .94 / len(DEMO_OPS[index]), 6)} for op in DEMO_OPS[index]}
    if unsupported:
        counts[unsupported] = {"ok": 0, "failed": 0, "unsupported": 1, "ok_seconds": 0}
    for op, total in (("EXEC", data_time + branch_time * .06), ("CONNECT", branch_time * .06),
                      ("READ", data_time * .7), ("UPDATE", data_time * .3)):
        counts[op] = {"ok": succeeded, "failed": 0, "unsupported": 0, "ok_seconds": round(total, 6)}
    reason = {"unsupported": "Illustrative unsupported-operation outcome.",
              "failed": "Illustrative workflow-invariant failure.",
              "incomplete": "Illustrative outcome with eight skipped work units.",
              "timed_out": "Illustrative deadline exceeded."}.get(state)
    return {
        "demo": True, "note": DEMO_NOTE, "attempt_id": identity, "date": "2026-11-11",
        "source": f"demo/{identity}.json", "effective": {"seed": 42},
        "outcome": {"status": status, "reasons": [reason] if reason else [], "elapsed_sec": elapsed,
                    "setup_sec": setup, "completion_sec": elapsed if state == "verified" else None},
        "cleanup": {"status": "verified", "detail": "Illustrative cleanup result."},
        "child": {"exit_code": 1 if state == "failed" else 0, "ended": "killed" if state == "timed_out" else "exited",
                  "deadline_sec": 300, "log_tail": DEMO_NOTE},
        "evidence": {
            "status": f"unsupported:{unsupported}" if unsupported else "completed",
            "seed": 42, "timed_out": state == "timed_out", "elapsed_sec": elapsed,
            "work": {"expected": expected, "succeeded": succeeded, "failed": 1 if state == "failed" else 0,
                     "skipped": 8 if state == "incomplete" else 0},
            "worker_errors": [], "failed_verbs": {"unexpected": {}, "expected": {}},
            "unsupported_ops": [unsupported] if unsupported else [], "op_status_counts": counts,
            "invariants": {"enabled": True, "checked": 3, "passed": 2 if state == "failed" else 3,
                           "failed": 1 if state == "failed" else 0, "not_applicable": 0, "results": checks},
            "worker_time": {"branch_sec": branch_time, "data_sec": data_time,
                            "total_sec": round(branch_time + data_time, 3), "spine_sec": round(elapsed * .2, 3)},
            "backend_observations": [DEMO_NOTE],
        },
    }


def demo(suite: dict, catalog: dict[str, dict]) -> tuple[list[dict], list[dict], dict[str, dict]]:
    """Return deterministic micro rows, campaigns, and their downloadable demo records."""
    rows, campaigns, records = [], [], {}
    micro_times = (.13, .045, 2.8, 4.6, 1.9, 5.8, 7.2, 3.4)
    workflow_times = (48, 22, 35, 67, 29, 81)
    examples = {(2, 5): "timed_out", (3, 1): "unsupported", (4, 3): "failed",
                (5, 2): "incomplete", (6, 4): "unsupported"}
    for cpus in (8, 16):
        speed = 1 if cpus == 8 else .72
        for system_index, folder in enumerate(DEMO_SYSTEMS):
            identity = f"{folder}-{cpus}"
            meta = system_identity(catalog[folder])
            common = {**meta, "demo": True, "note": DEMO_NOTE, "version": "demo", "date": "2026-11-11",
                      "machine": f"demo-{cpus}cpu", "execution_profile": "local_single_host",
                      "environment": {"cpu": "Demo CPU (illustrative)", "cpus": cpus, "memory_bytes": cpus * 4 * 2**30},
                      "tags": ["Demo data", *meta["tags"]], "commit": "demo"}
            result = [[round(base * speed * (1 + system_index * .12 + (system_index * i % 5) * .09) * repeat, 4)
                       for repeat in (1.0, .88, .91)] for i, base in enumerate(micro_times)]
            if system_index == 6:
                result[-1][-1] = None
            row = {**common, "suite": suite["suite"], "seed": suite["seed"], "run_id": f"demo-{identity}",
                   "source": f"demo/{identity}-micro.json", "result": result,
                   "load_time": round((12 + system_index * 2.8) * speed, 3), "provision_time": round(.2 + system_index * .16, 3)}
            rows.append(row)
            attempts = {key: demo_attempt(f"{identity}-{key}", i,
                                         workflow_times[i] * speed * (.8 + ((system_index * 5 + i * 3) % 11) * .13),
                                         examples.get((system_index, i), "verified")) for i, key in enumerate(SCENARIOS)}
            campaign = {**common, "campaign_id": f"demo-{identity}", "folder": folder, "preset": "mini",
                        "group": f"demo-{cpus}cpu", "scenarios": list(SCENARIOS), "native_only": False,
                        "started": "2026-11-11T12:00:00+00:00", "finished": "2026-11-11T12:30:00+00:00",
                        "source": f"demo/{identity}-campaign.json", "attempts": attempts}
            campaigns.append(campaign)
            for record in [row, campaign, *attempts.values()]:
                records[record["source"]] = record
    return rows, campaigns, records
