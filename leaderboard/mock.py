"""Illustrative data for the local site only.

The demo cohorts include hosted and self-hosted systems in both suites on two
fictional host configurations. Their records are written only under .site/local/demo,
never into benchmark inputs. They do not describe provider hardware or capabilities.
"""

from __future__ import annotations

from hashlib import sha256

from leaderboard.connector import system_identity
from leaderboard.validate_macro import SCENARIOS

DEMO_NOTE = "Illustrative UI data. Timings, outcomes, and hardware are not benchmark measurements."
# Version strings are fixture values, not detected server versions.
DEMO_SYSTEMS = {
    "dolt_mysql": "1.81.2", "dolt": "0.54.10", "chronos": "0.1.0",
    "matrixone": "3.0.0", "seekdb": "1.0.0", "ik_db": "0.1.0",
    "file_copy": "18.0", "neon": "17.6", "tiger": "17.6", "xata": "17.6",
}
DEMO_OPS = (
    ("BRANCH", "COMMIT", "DIFF", "DELETE"),
    ("BRANCH", "COMMIT", "MERGE", "REVERT", "REBASE", "DELETE"),
    ("BRANCH", "COMMIT", "MERGE", "DELETE"),
    ("BRANCH", "COMMIT", "REBASE", "DELETE"),
    ("COMMIT", "BRANCH", "DIFF", "RESET", "DELETE"),
    ("BRANCH", "COMMIT", "RESET", "REBASE", "MERGE", "DELETE"),
)


def demo_attempt(identity: str, index: int, elapsed: float, state: str) -> dict:
    """A complete sidebar fixture, including deliberate non-success examples."""
    elapsed = 300.0 if state == "timed_out" else round(elapsed, 3)
    setup = round(1.2 + index * .45, 3)
    status = "incomplete" if state == "unsupported" else state
    unsupported = ("RESET" if index == 4 else "REBASE") if state == "unsupported" else None
    expected = 128 + index * 32
    succeeded = expected if state == "verified" else expected - 8 if state == "incomplete" else expected // 2
    checks = [{"name": name, "passed": not (state == "failed" and i == 2),
               "detail": "Expected state differs." if state == "failed" and i == 2 else "Expected state matches."}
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
    reason = {"unsupported": f"{unsupported} is not supported.",
              "failed": "The workflow invariant did not hold.",
              "incomplete": "Eight required work units were skipped.",
              "timed_out": "The workflow exceeded its 300-second deadline."}.get(state)
    return {
        "demo": True, "note": DEMO_NOTE, "attempt_id": f"bb_{sha256(identity.encode()).hexdigest()[:8]}", "date": "2026-11-11",
        "source": f"demo/{identity}.json", "effective": {"seed": 42},
        "outcome": {"status": status, "reasons": [reason] if reason else [], "elapsed_sec": elapsed,
                    "setup_sec": setup, "completion_sec": elapsed if state == "verified" else None},
        "cleanup": {"status": "verified", "detail": "Removed all workflow branches."},
        "child": {"exit_code": -9 if state == "timed_out" else 1 if state == "failed" else 0,
                  "ended": "killed" if state == "timed_out" else "exited", "deadline_sec": 300,
                  "log_tail": reason or f"Completed {expected} work units. Passed all three correctness checks."},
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
        group = sha256(f"host-{cpus}".encode()).hexdigest()[:12]
        for system_index, (folder, version) in enumerate(DEMO_SYSTEMS.items()):
            identity = f"{folder}-{cpus}"
            run_id = sha256(identity.encode()).hexdigest()[:8]
            meta = system_identity(catalog[folder])
            common = {**meta, "demo": True, "note": DEMO_NOTE, "version": version, "date": "2026-11-11",
                      "machine": f"aws-m7a-{cpus // 4}xlarge-us-east-1", "execution_profile": "local_single_host",
                      "environment": {"cpu": "AMD EPYC", "cpus": cpus, "memory_bytes": cpus * 4 * 2**30},
                      "tags": meta["tags"], "commit": sha256(b"branchbench2-fixture").hexdigest()[:40]}
            result = [[round(base * speed * (1 + system_index * .12 + (system_index * i % 5) * .09) * repeat, 4)
                       for repeat in (1.0, .88, .91)] for i, base in enumerate(micro_times)]
            if system_index == 6:
                result[-1][-1] = None
            row = {**common, "suite": suite["suite"], "seed": suite["seed"], "run_id": run_id,
                   "source": f"demo/{identity}-micro.json", "result": result,
                   "load_time": round((12 + system_index * 2.8) * speed, 3), "provision_time": round(.2 + system_index * .16, 3)}
            rows.append(row)
            attempts = {key: demo_attempt(f"{identity}-{key}", i,
                                         workflow_times[i] * speed * (.8 + ((system_index * 5 + i * 3) % 11) * .13),
                                         examples.get((system_index, i), "verified")) for i, key in enumerate(SCENARIOS)}
            campaign = {**common, "campaign_id": run_id, "folder": folder, "preset": "full",
                        "group": group, "scenarios": list(SCENARIOS), "native_only": False,
                        "started": "2026-11-11T12:00:00+00:00", "finished": "2026-11-11T12:30:00+00:00",
                        "source": f"demo/{identity}-campaign.json", "attempts": attempts}
            campaigns.append(campaign)
            for record in [row, campaign, *attempts.values()]:
                records[record["source"]] = record
    return rows, campaigns, records
