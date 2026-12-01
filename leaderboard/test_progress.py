"""Progress counts this attempt's finished work and visible entries, not files or older runs."""

import json
from pathlib import Path
from unittest.mock import patch

from leaderboard import import_results, progress, submit


def test_workload_uses_the_selected_lanes_scales_and_modes() -> None:
    prod_label, prod_steps, prod_entries = progress.workload(["--phase", "prod", "--lane", "all"])
    assert (prod_steps, prod_entries) == (17, 7)
    assert prod_label == "Microbenchmark W=1,2,4,8 / Data operations / Macrobenchmark Standard workload, Simulation enabled + Native only"
    alpha_label, alpha_steps, alpha_entries = progress.workload(
        ["--phase", "alpha", "--lane", "all", "--smoke"]
    )
    assert (alpha_steps, alpha_entries) == (7, 2)
    assert alpha_label == (
        "Microbenchmark W=1 (reduced repetitions) · scale / Macrobenchmark Reduced workload, Simulation enabled"
    )
    assert progress.workload(["--phase", "prod", "--lane", "dataops"]) == ("Data operations", 1, 1)
    assert progress.workload(["--phase", "prod", "--lane", "macro", "--macro-mode", "simulation"])[1:] == (6, 1)
    assert progress.workload(["--phase", "prod", "--lane", "all", "--scales", "1", "--macro-mode", "simulation"])[1:] == (8, 3)
    assert progress.workload(["--phase", "prod", "--lane", "micro", "--axes", "rows"])[1:] == (1, 1)


def test_only_finished_records_advance_progress() -> None:
    log = """=== [micro:W=1] dolt (machine=prod) ===
verbs bb_00000001: exit 0, timed out False, cleanup verified, server stopped; /home/ubuntu/board/dolt/verbs/20261130/bb_00000001.json
=== [dataops] dolt (machine=prod) ===
dataops bb_00000005: exit 0, timed out False, cleanup verified, server stopped; /home/ubuntu/board/dolt/dataops/20261130/bb_00000005.json
=== [macro:full:simulation] dolt (machine=prod) ===
campaign 00000003: full preset, native_only False; /home/ubuntu/board/dolt/macro/20261130/campaign_00000003.json
rl_env: attempt bb_00000002, deadline 120 min
rl_env: child exited, engine status 'failed', cleanup verified; /home/ubuntu/board/dolt/macro/20261130/bb_00000002.json
context_mgmt: attempt bb_00000004, deadline 120 min
"""
    done, status = progress.log_progress(log + log)
    assert done == 3
    assert status == "Running S2 Agent context management (simulation)"


def test_visibility_needs_this_attempts_own_served_entries(tmp_path: Path) -> None:
    receipt = tmp_path / "receipt.json"
    micro = "dolt/verbs/20261130/bb_11111111.json"
    dataops = "dolt/dataops/20261130/bb_55555555.json"
    campaign = "dolt/macro/20261130/campaign_22222222.json"
    nested = "dolt/macro/20261130/bb_33333333.json"
    assert progress.publication(receipt, "published", (set(), set()), 3) == "Awaiting import"
    receipt.write_text(json.dumps({"status": "fetched", "marker": {"files": [micro, dataops, campaign, nested]}}))
    assert progress.publication(receipt, "published", ({"dolt/verbs/20261129/bb_44444444.json", nested}, set()), 3) == "0/3 shown"
    assert progress.publication(receipt, "published", ({micro}, set()), 3) == "1/3 shown"
    assert progress.publication(receipt, "published", ({micro, dataops, campaign}, set()), 3) == "3/3 shown"
    assert progress.publication(receipt, "published", None, 3) == "Could not verify"


def test_unreachable_worker_does_not_hide_other_workers_or_expose_manifest(tmp_path: Path) -> None:
    batch = "00000000000040008000000000000001"
    manifest = {"version": 1, "batch": batch, "phase": "prod", "started_at": "2026-11-30T00:00:00Z",
                "systems": {"a": {"system": "A"}, "b": {"system": "B"}}, "workers": {
                    "a": {"state": "published"}, "b": {"state": "running", "stack": "worker-b", "public_ip": "192.0.2.1"}}}
    submit.save_manifest(manifest, tmp_path)
    with patch("leaderboard.progress.subprocess.run", side_effect=OSError("private diagnostic")):
        report = progress.snapshot(tmp_path, import_results.State(tmp_path / "imports"), str(tmp_path / "site"))
    first, second = report["batches"][0]["workers"]
    assert (first["done"], first["publication"]) == (17, "Awaiting import")
    assert (second["done"], second["status"]) == (None, "Worker unavailable")
    assert "192.0.2.1" not in json.dumps(report)
    assert "private diagnostic" not in json.dumps(report)
