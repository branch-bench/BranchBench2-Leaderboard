import json
from pathlib import Path

import pytest

from leaderboard import import_results, pages, site, submit


MICRO = "dolt/verbs/20261130/bb_11111111.json"
DATAOPS = "dolt/dataops/20261130/bb_44444444.json"
CAMPAIGN = "dolt/macro/20261130/campaign_22222222.json"
ATTEMPT = "dolt/macro/20261130/bb_33333333.json"
BATCH = "00000000000040008000000000000001"


def results(root: Path, micro: str = MICRO) -> Path:
    root.mkdir()
    (root / "data.js").write_text(
        f'const verbs = {json.dumps([{"source": micro}])};\nconst verbsExcluded = [];\n'
        f'const dataOps = {json.dumps([{"source": DATAOPS}])};\nconst dataOpsExcluded = [];\n'
    )
    campaigns = [{"source": CAMPAIGN, "attempts": {"s1": {"source": ATTEMPT}}}]
    (root / "macro-data.js").write_text(f"const macroCampaigns = {json.dumps(campaigns)};\nconst macroExcluded = [];\n")
    for name in (MICRO, DATAOPS, CAMPAIGN, ATTEMPT):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"record": name}))
    return root


def test_release_has_only_linked_evidence_and_reports_against_its_own_indexes(tmp_path: Path) -> None:
    source = results(tmp_path / "results")
    (source / "progress.json").write_text('{"checked":"old","batches":[]}')
    (source / "local-only.txt").write_text("not a published record")
    runs, out = tmp_path / "runs", tmp_path / "site"
    state = import_results.State(tmp_path / "state")
    submit.save_manifest({"version": 1, "batch": BATCH, "phase": "prod", "started_at": "2026-11-30T00:00:00Z",
                          "workload": ["--phase", "prod", "--lane", "all", "--scales", "1", "--macro-mode", "simulation"],
                          "systems": {"dolt": {"system": "Doltgres"}}, "workers": {"dolt": {"state": "published"}}}, runs)
    receipt = state.receipt(import_results.MarkerId(import_results.MANUAL, BATCH, "dolt"))
    receipt.parent.mkdir(parents=True)
    receipt.write_text(json.dumps({"status": "fetched", "marker": {"files": [MICRO, DATAOPS, CAMPAIGN, ATTEMPT]}}))
    pages.assemble(str(source), out, "a" * 40, runs, state)
    files = {p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file()}
    assert files == {*site.PAGES["prod"], *import_results.INDEXES, MICRO, DATAOPS, CAMPAIGN, ATTEMPT, "progress.json"}
    for name in (*import_results.INDEXES, MICRO, DATAOPS, CAMPAIGN, ATTEMPT):
        assert (out / name).read_bytes() == (source / name).read_bytes()
    report = json.loads((out / "progress.json").read_text())
    assert report["checked"] != "old"
    assert report["batches"][0]["workers"][0]["publication"] == "3/3 shown"


@pytest.mark.parametrize("missing", ["data.js", ATTEMPT])
def test_incomplete_results_do_not_produce_a_progress_report(tmp_path: Path, missing: str) -> None:
    source = results(tmp_path / "results")
    (source / missing).unlink()
    out = tmp_path / "site"
    with pytest.raises(ValueError, match="Missing or empty result file"):
        pages.assemble(str(source), out, "a" * 40, tmp_path, import_results.State(tmp_path / "state"))
    assert not (out / "progress.json").exists()


def test_index_cannot_publish_an_unrelated_file(tmp_path: Path) -> None:
    source = results(tmp_path / "results", micro="run.html")
    with pytest.raises(ValueError, match="outside the public record layout"):
        pages.assemble(str(source), tmp_path / "site", "a" * 40, tmp_path, import_results.State(tmp_path / "state"))
    assert not (tmp_path / "site").exists()
