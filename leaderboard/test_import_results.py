"""The results importer: what it fetches, what it builds and when it publishes.
A local directory stands in for the bucket and for the published site. No AWS call."""

from __future__ import annotations

import copy
import json
import os
import shutil
import tempfile
import threading
import unittest
import unittest.mock
import uuid
from dataclasses import dataclass, field
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from leaderboard import build_macro, dataops, import_results, verbs
from leaderboard.connector import system_catalog, system_identity
from leaderboard.import_results import MANUAL, DirectoryBucket, ImportFailed, MarkerId, S3Bucket, State
from leaderboard.test_macro import CAMPAIGN, attempt_payload, campaign_record
from leaderboard.validate_macro import SCENARIOS, validate, validate_campaign
from microbench.verbs.grid import BASE, VERBS, points_for_run

ENGINE_A, ENGINE_B = "a" * 40, "b" * 40
# A system package that the installed engine does not have.
NEW_DB = {"system": "NewDB", "proprietary": "no", "hosted": "no", "tuned": "no", "tags": ["Git-style branches"],
          "requirements": "The NewDB server binary.", "credentials": []}
OTHER_DB = {**NEW_DB, "system": "OtherDB"}
MACHINE = "aws-alpha-t3a.xlarge-us-east-1"
# Two manual batches. The first id sorts before the second.
BATCH_A, BATCH_B = uuid.UUID(int=1, version=4).hex, uuid.UUID(int=(0xF << 124) | 1, version=4).hex


def campaign_head(campaign_id: str, started: str = "2026-12-01T10:00:00+00:00", **changes) -> dict:
    return {**CAMPAIGN, "id": campaign_id, "machine": MACHINE, "started": started, **changes}


def hashless_campaign(meta: dict, head: dict, *, phase: str = "alpha", engine: str = ENGINE_A,
                      changes: dict | None = None) -> list[dict]:
    """The seven schema 4 records of one campaign as the BranchBench2 workflow writes them:
    the campaign record and one attempt per scenario, with no digest and no outcome.
    ``changes`` replaces top-level fields of all seven."""
    provenance = {
        "schema_version": 4, "phase": phase, "execution_profile": "economic_single_vm",
        "source": {"commit": engine, "dirty": False, "changed_during_run": False},
    }
    records, attempts = [], {}
    for index, scenario in enumerate(head["scenarios"]):
        attempt_id = f"bb_{head['id'][:7]}{index}"
        attempts[scenario] = attempt_id
        payload = attempt_payload(attempt_id=attempt_id, scenario=scenario, campaign=head, date=head["started"][:10],
                                  machine=head["machine"])
        del payload["lock_sha256"], payload["outcome"]
        payload.update(provenance, engine={**payload["engine"], "commit": engine}, **system_identity(meta),
                       config={"preset": payload["config"]["preset"], "effective": payload["config"]["effective"]})
        records.append(payload)
    record = campaign_record(**head, attempts=attempts, system=meta["system"])
    del record["lock_sha256"]
    record.update(provenance, engine={**record["engine"], "commit": engine})
    records.insert(0, record)
    for item in records:
        item.update(copy.deepcopy(changes or {}))
    return records


def hashless_verbs(meta: dict, run_id: str, *, scale: int = 1, started: str = "2026-12-01T12:00:00+00:00",
                   phase: str = "alpha", engine: str = ENGINE_A, **changes) -> dict:
    """One digest-free verbs record: every grid point present and reported unsupported."""
    expected = [point.id for point in points_for_run(scale)]
    return {
        "suite": verbs.VERBS_SUITE, "phase": phase, "run_id": run_id, "system": meta["system"], "scale": scale,
        "base": dict(BASE), "verbs": list(VERBS), "axes": None, "reps": 10, "warmup": 3, "expected_points": expected,
        "machine": MACHINE, "execution_profile": "economic_single_vm", "date": started[:10], "started": started,
        "version": "1.0.0", "native_only": False, "exit_code": 0, "timed_out": False,
        "cleanup": {"status": "verified", "detail": "clean"}, "server": {"started_here": True, "stop": "stopped"},
        "storage_scope": None,
        "stats": {"status": "completed", "scale": scale, "reps": 10, "warmup": 3, "native_only": False,
                  "points": [{"id": point, "verb": point.split(":", 1)[0], "status": "unsupported", "failed": 0,
                              "unsupported": "not implemented"} for point in expected]},
        "source": {"commit": engine, "dirty": False, "changed_during_run": False},
        "engine": {"name": "db-fork", "version": "0.2.0", "url": "https://github.com/branch-bench/BranchBench2.git", "commit": engine},
        "python": "3.13.14", "platform": "Linux 7.0.0 x86_64",
        "environment": {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30},
        **changes,
    }


def smoke_verbs(meta: dict, run_id: str, **changes) -> dict:
    """The one record of a manual Alpha smoke: the eight scale points at W=1, each timed once
    with no warm-up, on one row where the standard base has 100."""
    base = {**BASE, "rows": 1, "written": 1, "distance": 1, "upstream": 1}
    points = points_for_run(1, None, ["scale"])
    sample = 0.004
    stats = {"status": "completed", "scale": 1, "reps": 1, "warmup": 0, "native_only": False,
             "points": [{"id": point.id, "verb": point.axis.verb, "params": {**base, "scale": 1}, "status": "ok", "failed": 0,
                         "reps": [{"timed": True, "status": "OK", "latency": sample}],
                         "latency": {"n": 1, "p50": sample, "p10": sample, "p90": sample, "min": sample, "max": sample}}
                        for point in points]}
    return hashless_verbs(meta, run_id, axes=["scale"], reps=1, warmup=0, base=base,
                          expected_points=[point.id for point in points], stats=stats, **changes)


def hashless_dataops(meta: dict, run_id: str, *, started: str = "2026-12-01T12:30:00+00:00",
                     phase: str = "prod", engine: str = ENGINE_A, **changes) -> dict:
    """One digest-free dataops record as BranchBench2's measure.py writes it."""
    operations, clients = list(dataops.OPERATIONS), [1, 8]
    points = [
        dataops.summarize_point(
            op, c, 2, 100,
            [dataops.Call(True, 0.002 + i * 0.0001, 1.0 + i * 0.002, 1.0 + (i + 1) * 0.002, 4096, 4096) for i in range(2 * c)],
            0.004 * c,
            {"total_ops": 2 * c, "failed_ops": 0, "elapsed_time": 0.004 * c, "throughput": 500.0, "wall_time": 0.004 * c},
            "database" if c == 1 else None,
        )
        for op in operations for c in clients
    ]
    return {
        "suite": dataops.DATAOPS_SUITE, "phase": phase, "run_id": run_id, "system": meta["system"],
        "machine": MACHINE, "date": started[:10], "started": started, "version": "1.0.0", "native_only": False,
        "workload": {"dataset": dataops.DATASET, "table": dataops.TABLE, "operations": operations, "clients": clients,
                     "range_size": 100, "calls_per_client": 2, "warmup_calls_per_client": 1},
        "exit_code": 0, "timed_out": False,
        "cleanup": {"status": "verified", "detail": "clean"}, "server": {"started_here": True, "stop": "stopped"},
        "points": points,
        "source": {"commit": engine, "dirty": False, "changed_during_run": False},
        "engine": {"name": "db-fork", "version": "0.2.0", "url": "https://github.com/branch-bench/BranchBench2.git", "commit": engine},
        "python": "3.13.14", "platform": "Linux 7.0.0 x86_64",
        "environment": {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30},
        "execution_profile": "economic_single_vm",
        **changes,
    }


def relative_name(system: str, record: dict) -> str:
    if record.get("suite") == verbs.VERBS_SUITE:
        return f"{system}/verbs/{record['date'].replace('-', '')}/{record['run_id']}.json"
    if record.get("suite") == dataops.DATAOPS_SUITE:
        return f"{system}/dataops/{record['date'].replace('-', '')}/{record['run_id']}.json"
    if record.get("record") == "campaign":
        return f"{system}/macro/{record['started'][:10].replace('-', '')}/campaign_{record['id']}.json"
    return f"{system}/macro/{record['date'].replace('-', '')}/{record['attempt_id']}.json"


@dataclass
class Counting:
    """A bucket that records every download."""

    inner: DirectoryBucket
    downloads: list[str] = field(default_factory=list)

    def keys(self, prefix: str) -> list[str]:
        return self.inner.keys(prefix)

    def download(self, key: str, target: Path) -> None:
        self.downloads.append(key)
        self.inner.download(key, target)


class Importer(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.store, self.live = self.root / "bucket", self.root / "site"
        self.store.mkdir()
        self.live.mkdir()
        self.bucket = Counting(DirectoryBucket(self.store))
        self.state = State(self.root / "state")
        self.outputs = 0

    def put(self, run: str, attempt: str, system: str, meta: dict, records: list[dict], *, phase: str = "alpha",
            engine: str = ENGINE_A, marker: bool = True, files: list[str] | None = None, withhold: tuple[str, ...] = ()) -> list[str]:
        """Upload one system's records the way the producer does: payload first, marker last."""
        names = [relative_name(system, record) for record in records]
        for name, record in zip(names, records):
            if name not in withhold:
                path = self.store / "runs" / run / attempt / system / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(record))
        if marker:
            path = self.store / "completed" / run / attempt / f"{system}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({"phase": phase, "system": system, "meta": meta, "engine_sha": engine,
                                        "files": names if files is None else files}))
        return names

    def run_import(self, **options) -> tuple[import_results.Outcome, Path]:
        self.outputs += 1
        out = self.root / f"out-{self.outputs}"
        return import_results.run(self.bucket, self.state, str(self.live), out, **options), out

    def publish(self, out: Path) -> None:
        """What the publish job does with a changed output directory."""
        shutil.copytree(out, self.live, dirs_exist_ok=True)

    def constants(self, directory: Path) -> dict:
        return {name: value for index in import_results.INDEXES
                for name, value in import_results.index_constants((directory / index).read_text()).items()}

    def test_a_system_the_installed_engine_does_not_know_is_published_from_its_marker(self) -> None:
        self.assertNotIn("newdb", system_catalog())
        names = self.put("9001", "1", "newdb", NEW_DB,
                         [*hashless_campaign(NEW_DB, campaign_head("1a2b3c4d")), hashless_verbs(NEW_DB, "bb_0a0a0a0a")])
        outcome, out = self.run_import()
        self.assertTrue(outcome.changed)
        self.assertEqual(outcome.warnings, [])
        page = self.constants(out)
        self.assertEqual(page["systems"]["newdb"], NEW_DB)
        for installed in system_catalog(runnable=True):
            self.assertIn(installed, page["systems"], "a system without a measurement stays on the roster")
        [campaign] = page["macroCampaigns"]
        self.assertEqual((campaign["folder"], campaign["system"], campaign["phase"], campaign["engine_commit"]),
                         ("newdb", "NewDB", "alpha", ENGINE_A))
        self.assertEqual(campaign["group"], f"macro-1.4/alpha/mini/simulation/{MACHINE}")
        self.assertEqual(set(campaign["attempts"]), set(SCENARIOS))
        for attempt in campaign["attempts"].values():
            self.assertEqual(attempt["outcome"]["status"], "verified", "the importer derives the outcome from the evidence")
            self.assertEqual(attempt["outcome"]["completion_sec"], 12.5)
        [record] = page["verbs"]
        self.assertEqual((record["system"], record["phase"], record["outcome"]["status"]), ("NewDB", "alpha", "verified"))
        self.assertNotIn("sha256", json.dumps([campaign, record]), "a digest-free record gets no digest on the page")
        self.assertEqual(sorted(outcome.sent), sorted(names))
        for name in names:
            self.assertTrue((out / name).is_file(), name)
        self.assertEqual(page["macroExcluded"] + page["verbsExcluded"], [])

    def test_a_partial_upload_is_invisible_and_a_missing_file_is_retried(self) -> None:
        records = hashless_campaign(NEW_DB, campaign_head("1a2b3c4d"))
        self.put("9001", "1", "newdb", NEW_DB, records, marker=False)
        outcome, _ = self.run_import()
        self.assertEqual((outcome.built.campaigns, self.bucket.downloads), ([], []), "no marker, nothing is read")

        missing = relative_name("newdb", records[3])
        self.put("9002", "1", "newdb", NEW_DB, records, withhold=(missing,))
        outcome, _ = self.run_import()
        self.assertEqual(outcome.built.campaigns, [])
        self.assertEqual(len(outcome.warnings), 1)
        self.assertIn("completed/9002/1/newdb.json", outcome.warnings[0])
        self.assertFalse(self.state.receipt(import_results.MarkerId("9002", "1", "newdb")).exists(), "no receipt, so it is retried")
        self.assertFalse(self.state.payload(import_results.MarkerId("9002", "1", "newdb")).exists())

        self.put("9002", "1", "newdb", NEW_DB, records)
        outcome, _ = self.run_import()
        self.assertEqual([campaign["campaign_id"] for campaign in outcome.built.campaigns], ["1a2b3c4d"])
        self.assertEqual(outcome.warnings, [])

    def test_an_unchanged_poll_downloads_nothing_and_publishes_nothing(self) -> None:
        self.put("9001", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("1a2b3c4d")))
        outcome, out = self.run_import()
        self.assertEqual(len(self.bucket.downloads), 8, "one marker and its seven records")
        self.publish(out)

        self.bucket.downloads.clear()
        outcome, out = self.run_import()
        self.assertFalse(outcome.changed)
        self.assertEqual((self.bucket.downloads, outcome.sent), ([], []))
        self.assertEqual(sorted(path.name for path in out.iterdir()), ["data.js", "macro-data.js"])

        later = self.put("9002", "1", "otherdb", OTHER_DB,
                         hashless_campaign(OTHER_DB, campaign_head("5e6f7a8b", "2026-12-02T10:00:00+00:00"), engine=ENGINE_B),
                         engine=ENGINE_B)
        outcome, out = self.run_import()
        self.assertTrue(outcome.changed)
        self.assertEqual(sorted(self.bucket.downloads), sorted(["completed/9002/1/otherdb.json", *(f"runs/9002/1/otherdb/{name}" for name in later)]))
        self.assertEqual(sorted(outcome.sent), sorted(later), "only the records the site does not link yet")
        newest, older = self.constants(out)["macroCampaigns"]
        self.assertEqual((newest["folder"], older["folder"]), ("otherdb", "newdb"))
        self.assertEqual(newest["group"], older["group"], "another engine revision with the same workload joins the comparison")

    def test_a_replayed_job_replaces_its_lower_attempt_and_another_run_is_kept(self) -> None:
        self.put("9001", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("11111111", "2026-12-01T10:00:00+00:00")))
        self.put("9001", "2", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("22222222", "2026-12-01T11:00:00+00:00")))
        outcome, _ = self.run_import()
        self.assertEqual([campaign["campaign_id"] for campaign in outcome.built.campaigns], ["22222222"])

        self.put("9005", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("33333333", "2026-12-03T10:00:00+00:00")))
        outcome, _ = self.run_import()
        self.assertEqual([campaign["campaign_id"] for campaign in outcome.built.campaigns], ["33333333", "22222222"])
        self.assertEqual(len({campaign["source"] for campaign in outcome.built.campaigns}), 2)

    def test_the_same_records_under_two_runs_make_one_row(self) -> None:
        records = hashless_campaign(NEW_DB, campaign_head("1a2b3c4d"))
        self.put("9001", "1", "newdb", NEW_DB, records)
        self.put("9002", "1", "newdb", NEW_DB, records)
        outcome, _ = self.run_import()
        self.assertEqual(len(outcome.built.campaigns), 1)
        self.assertEqual(outcome.built.macro_excluded, [])

        # A valid campaign whose seven files have the same names and other content.
        self.put("9003", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("1a2b3c4d"), changes={"version": "9.9.9"}))
        outcome, _ = self.run_import()
        self.assertEqual([campaign["version"] for campaign in outcome.built.campaigns], ["1.81.2"], "a published path keeps its first content")
        self.assertTrue(any("already published this path with other content" in item["reason"] for item in outcome.built.macro_excluded))

    def test_marker_names_are_checked_before_any_download(self) -> None:
        records = hashless_campaign(NEW_DB, campaign_head("1a2b3c4d"))
        good = [relative_name("newdb", record) for record in records]
        bad = {
            "9101": [*good, "newdb/macro/20261201/../../../../escape.json"],
            "9102": [*good, "/etc/passwd"],
            "9103": [*good, "otherdb/macro/20261201/bb_00000001.json"],
            "9104": [*good, "newdb/macro/20261201/notes.txt"],
            "9105": [*good, good[0]],
            "9106": [],
        }
        for run, files in bad.items():
            self.put(run, "1", "newdb", NEW_DB, records, files=files)
        self.put("9107", "1", "newdb", {**NEW_DB, "hosted": "maybe"}, records)
        self.put("9108", "1", "newdb", NEW_DB, records, engine="main")
        self.put("9109", "1", "newdb", NEW_DB, records, phase="local")
        (self.store / "completed" / "9110" / "1").mkdir(parents=True)
        (self.store / "completed" / "9110" / "1" / "newdb.json").write_text("{not json")
        outcome, _ = self.run_import()
        self.assertEqual(outcome.built.campaigns, [])
        self.assertEqual(sorted(self.bucket.downloads), sorted(f"completed/{run}/1/newdb.json" for run in [*bad, "9107", "9108", "9109", "9110"]),
                         "a rejected marker downloads no payload")
        self.assertEqual(len(outcome.built.macro_excluded), 10)
        self.assertTrue(all(item["reason"].startswith("rejected completed marker: ") for item in outcome.built.macro_excluded))
        self.assertFalse((self.root / "escape.json").exists())

        self.bucket.downloads.clear()
        self.run_import()
        self.assertEqual(self.bucket.downloads, [], "a rejected marker has a receipt and is not fetched again")

    def test_a_key_that_is_not_a_marker_is_reported_and_ignored(self) -> None:
        for key in ("completed/9001/newdb.json", "completed/x/1/newdb.json", "completed/9001/1/NewDB.json", "completed/9001/1/newdb.txt"):
            path = self.store / key
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("{}")
        outcome, _ = self.run_import()
        self.assertEqual(len(outcome.warnings), 4)
        self.assertEqual(self.bucket.downloads, [])

    def test_a_record_must_agree_with_its_marker(self) -> None:
        self.put("9001", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("11111111"), engine=ENGINE_B), engine=ENGINE_A)
        self.put("9002", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("22222222"), phase="prod"), phase="alpha")
        self.put("9003", "1", "newdb", {**NEW_DB, "system": "Renamed"}, hashless_campaign(NEW_DB, campaign_head("33333333")))
        outcome, _ = self.run_import()
        self.assertEqual(outcome.built.campaigns, [])
        reasons = {item["source"]: item["reason"] for item in outcome.built.macro_excluded}
        self.assertIn("engine commit differs", reasons["newdb/macro/20261201/campaign_11111111.json"])
        self.assertIn("phase differs", reasons["newdb/macro/20261201/campaign_22222222.json"])
        self.assertIn("system differs", reasons["newdb/macro/20261201/campaign_33333333.json"])

    def test_a_failed_verbs_child_is_excluded_and_the_rest_of_its_run_is_kept(self) -> None:
        broken = hashless_verbs(NEW_DB, "bb_0b0b0b0b", scale=2, exit_code=1, stats=None)
        self.put("9001", "1", "newdb", NEW_DB,
                 [*hashless_campaign(NEW_DB, campaign_head("1a2b3c4d")), hashless_verbs(NEW_DB, "bb_0a0a0a0a"), broken])
        outcome, out = self.run_import()
        self.assertEqual(len(outcome.built.campaigns), 1)
        self.assertEqual([record["run_id"] for record in outcome.built.verbs], ["bb_0a0a0a0a"])
        [excluded] = outcome.built.verbs_excluded
        self.assertEqual(excluded["source"], relative_name("newdb", broken))
        self.assertIn("child exited with code 1", excluded["reason"])
        self.assertFalse((out / relative_name("newdb", broken)).exists(), "an excluded record is not published")

    def test_a_failed_workflow_is_a_measured_result(self) -> None:
        """A scenario the system could not finish stays on the board as its outcome, not as an exclusion."""
        records = hashless_campaign(NEW_DB, campaign_head("1a2b3c4d"))
        failed = records[1]
        failed["evidence"]["work"] = {"expected": 8, "succeeded": 6, "failed": 2, "skipped": 0}
        self.put("9001", "1", "newdb", NEW_DB, records)
        outcome, _ = self.run_import()
        [campaign] = outcome.built.campaigns
        self.assertEqual(campaign["attempts"][failed["scenario"]]["outcome"]["status"], "failed")
        self.assertIsNone(campaign["attempts"][failed["scenario"]]["outcome"]["completion_sec"])

    def test_micro_keeps_the_newest_record_of_a_slot_and_partial_scales(self) -> None:
        self.put("9001", "1", "newdb", NEW_DB, [hashless_verbs(NEW_DB, "bb_0a0a0a01", started="2026-12-01T12:00:00+00:00"),
                                                hashless_verbs(NEW_DB, "bb_0a0a0a02", scale=2, started="2026-12-01T13:00:00+00:00")])
        self.put("9002", "1", "newdb", NEW_DB, [hashless_verbs(NEW_DB, "bb_0a0a0a03", started="2026-12-02T12:00:00+00:00", engine=ENGINE_B)],
                 engine=ENGINE_B)
        self.put("9003", "1", "newdb", NEW_DB, [hashless_verbs(NEW_DB, "bb_0a0a0a04", started="2026-12-03T12:00:00+00:00", phase="prod")],
                 phase="prod")
        outcome, out = self.run_import()
        shown = {(record["scale"], record["phase"]): record["run_id"] for record in outcome.built.verbs}
        self.assertEqual(shown, {(1, "alpha"): "bb_0a0a0a03", (2, "alpha"): "bb_0a0a0a02", (1, "prod"): "bb_0a0a0a04"},
                         "the newer W=1 run replaces the older one; W=2 and the other phase keep their own rows")
        self.assertEqual(outcome.built.campaigns, [], "a micro-only run is complete without a macro campaign")
        self.assertFalse((out / "newdb/verbs/20261201/bb_0a0a0a01.json").exists(), "a replaced record is not linked")

    def test_only_campaigns_with_equal_declared_settings_share_a_group(self) -> None:
        def group_of(run: str, campaign_id: str, started: str, *, system: str = "newdb", meta: dict = NEW_DB, phase: str = "alpha",
                     changes: dict | None = None, **head) -> None:
            self.put(run, "1", system, meta, hashless_campaign(meta, campaign_head(campaign_id, started, **head), phase=phase, changes=changes),
                     phase=phase)

        group_of("9001", "00000001", "2026-12-01T10:00:00+00:00")
        group_of("9002", "00000002", "2026-12-02T10:00:00+00:00", system="otherdb", meta=OTHER_DB)
        group_of("9003", "00000003", "2026-12-03T10:00:00+00:00", phase="prod")
        group_of("9004", "00000004", "2026-12-04T10:00:00+00:00", machine="aws-prod-c8i.4xlarge-us-east-1")
        # The same machine label on other hardware is another host, so another comparison.
        group_of("9005", "00000005", "2026-12-05T10:00:00+00:00", changes={"environment": {"cpu": "Other CPU", "cpus": 8, "memory_bytes": 16 * 2**30}})
        # A few pages of memory more or less are the same host.
        group_of("9006", "00000006", "2026-12-06T10:00:00+00:00", system="thirddb", meta={**NEW_DB, "system": "ThirdDB"},
                 changes={"environment": {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30 + 4096}})
        outcome, _ = self.run_import()
        groups = {campaign["campaign_id"]: campaign["group"] for campaign in outcome.built.campaigns}
        base = f"macro-1.4/alpha/mini/simulation/{MACHINE}"
        self.assertEqual(groups, {
            "00000001": base, "00000002": base, "00000006": base,
            "00000003": f"macro-1.4/prod/mini/simulation/{MACHINE}",
            "00000004": "macro-1.4/alpha/mini/simulation/aws-prod-c8i.4xlarge-us-east-1",
            "00000005": f"{base}-2",
        })

        # The same readable settings with another workload are another comparison: the later one gets the next ordinal.
        edited = hashless_campaign(NEW_DB, campaign_head("00000007", "2026-12-07T10:00:00+00:00"), engine=ENGINE_B)
        for attempt in edited[1:]:
            attempt["config"]["effective"]["workload"]["edited_between_revisions"] = True
        self.put("9007", "1", "newdb", NEW_DB, edited, engine=ENGINE_B)
        outcome, _ = self.run_import()
        groups = {campaign["campaign_id"]: campaign["group"] for campaign in outcome.built.campaigns}
        self.assertEqual((groups["00000007"], groups["00000005"], groups["00000001"]), (f"{base}-3", f"{base}-2", base))

    def test_legacy_schema_3_records_keep_their_row_and_stay_apart_from_new_runs(self) -> None:
        meta = system_catalog()["dolt_mysql"]
        head = {**CAMPAIGN, "id": "0badcafe", "machine": MACHINE}
        attempts, records = {}, []
        for index, scenario in enumerate(SCENARIOS):
            attempts[scenario] = f"bb_0badcaf{index}"
            records.append(attempt_payload(attempt_id=attempts[scenario], scenario=scenario, campaign=head, machine=MACHINE,
                                           execution_profile="economic_single_vm"))
        records.insert(0, campaign_record(**head, attempts=attempts, execution_profile="economic_single_vm"))
        engine = records[0]["engine"]["commit"]
        names = [relative_name("dolt_mysql", record) for record in records]
        for name, record in zip(names, records):
            path = self.store / "runs" / "legacy" / "0badcafe" / "dolt_mysql" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(record))
        marker = self.store / "completed" / "legacy" / "0badcafe" / "dolt_mysql.json"
        marker.parent.mkdir(parents=True)
        marker.write_text(json.dumps({"phase": "alpha", "system": "dolt_mysql", "meta": meta, "engine_sha": engine, "files": names}))
        self.put("9001", "1", "dolt_mysql", meta, hashless_campaign(meta, campaign_head("1a2b3c4d")))

        outcome, _ = self.run_import()
        new, legacy = outcome.built.campaigns
        self.assertEqual((new["campaign_id"], legacy["campaign_id"]), ("1a2b3c4d", "0badcafe"))
        # The legacy row is exactly what the unchanged schema 3 builder makes of the same files.
        board = self.root / "plain-board"
        shutil.copytree(self.store / "runs" / "legacy" / "0badcafe" / "dolt_mysql", board)
        [expected], _ = build_macro.build(board)
        self.assertEqual(legacy, expected)
        self.assertNotIn("phase", legacy)
        self.assertRegex(legacy["group"], r"^[0-9a-f]{12}$")
        self.assertNotEqual(new["group"], legacy["group"], "a legacy record never joins a new comparison")

    def test_an_import_never_removes_a_record_the_site_lists(self) -> None:
        """The site lists five campaigns that are not in the bucket yet: the import stops instead of dropping them."""
        self.put("9001", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("1a2b3c4d")))
        outcome, out = self.run_import()
        self.publish(out)
        shutil.rmtree(self.state.root)
        shutil.rmtree(self.store)
        self.store.mkdir()
        self.put("9002", "1", "otherdb", OTHER_DB, hashless_campaign(OTHER_DB, campaign_head("5e6f7a8b")))
        with self.assertRaisesRegex(ImportFailed, r"lists 7 record\(s\) that no completed marker holds"):
            self.run_import()

    def test_a_host_without_data_and_a_republish_receive_every_linked_record(self) -> None:
        names = self.put("9001", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("1a2b3c4d")))
        outcome, out = self.run_import()
        self.publish(out)
        outcome, out = self.run_import(republish=True)
        self.assertTrue(outcome.changed)
        self.assertEqual(sorted(outcome.sent), sorted(names))

        (self.live / "data.js").write_text("<html>502 Bad Gateway</html>")
        with self.assertRaisesRegex(ImportFailed, "cannot be read"):
            self.run_import()
        outcome, out = self.run_import(republish=True)
        self.assertEqual(sorted(outcome.sent), sorted(names))

    def test_a_manual_batch_is_imported_from_its_own_keys_once_it_is_complete(self) -> None:
        records = [*hashless_campaign(NEW_DB, campaign_head("1a2b3c4d")), hashless_verbs(NEW_DB, "bb_0a0a0a0a")]
        marker = MarkerId(MANUAL, BATCH_A, "newdb")
        self.assertEqual(import_results.marker_id(f"completed/manual/{BATCH_A}/newdb.json"), marker)
        self.put(MANUAL, BATCH_A, "newdb", NEW_DB, records, marker=False)
        outcome, _ = self.run_import()
        self.assertEqual((outcome.built.campaigns, self.bucket.downloads), ([], []), "no marker, nothing is read")

        missing = relative_name("newdb", records[3])
        (self.store / marker.prefix / missing).unlink()
        self.put(MANUAL, BATCH_A, "newdb", NEW_DB, records, withhold=(missing,))
        outcome, _ = self.run_import()
        self.assertEqual((outcome.built.campaigns, len(outcome.warnings)), ([], 1))
        self.assertFalse(self.state.receipt(marker).exists(), "no receipt, so it is retried")

        self.bucket.downloads.clear()
        names = self.put(MANUAL, BATCH_A, "newdb", NEW_DB, records)
        outcome, out = self.run_import()
        self.assertEqual(sorted(self.bucket.downloads), sorted([marker.key, *(f"runs/manual/{BATCH_A}/newdb/{name}" for name in names)]))
        self.assertEqual((len(outcome.built.campaigns), len(outcome.built.verbs), outcome.warnings), (1, 1, []))
        self.assertEqual(sorted(outcome.sent), sorted(names), "the site paths are the workflow's: no batch id in them")
        self.publish(out)

        self.bucket.downloads.clear()
        outcome, _ = self.run_import()
        self.assertEqual((outcome.changed, self.bucket.downloads, outcome.sent), (False, [], []))

    def test_manual_batches_stand_alone_beside_a_replayed_workflow_run(self) -> None:
        """Both keys say "manual". That is where the batches are stored, not a run that a later batch repeats."""
        self.put("9001", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("11111111", "2026-12-01T10:00:00+00:00")))
        self.put("9001", "2", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("22222222", "2026-12-02T10:00:00+00:00")))
        # The batch with the higher id holds the older measurements.
        self.put(MANUAL, BATCH_B, "newdb", NEW_DB, [*hashless_campaign(NEW_DB, campaign_head("33333333", "2026-12-03T10:00:00+00:00")),
                                                    smoke_verbs(NEW_DB, "bb_0a0a0a03", started="2026-12-03T12:00:00+00:00")])
        self.put(MANUAL, BATCH_A, "newdb", NEW_DB, [*hashless_campaign(NEW_DB, campaign_head("44444444", "2026-12-04T10:00:00+00:00")),
                                                    smoke_verbs(NEW_DB, "bb_0a0a0a04", started="2026-12-04T12:00:00+00:00")])
        outcome, _ = self.run_import()
        self.assertEqual([campaign["campaign_id"] for campaign in outcome.built.campaigns], ["44444444", "33333333", "22222222"],
                         "attempt 2 replaces attempt 1 of run 9001; both batches keep their campaign")
        self.assertEqual([record["run_id"] for record in outcome.built.verbs], ["bb_0a0a0a04"],
                         "Microbench shows the newest record of a slot by its time, not by its batch id")
        self.assertEqual(outcome.built.macro_excluded + outcome.built.verbs_excluded, [])

    def test_a_manual_key_names_a_random_uuid_as_32_lowercase_hex_digits(self) -> None:
        for batch in (BATCH_B.upper(), str(uuid.UUID(BATCH_A)), BATCH_A[:-1], BATCH_A[:12] + "1" + BATCH_A[13:], "1"):
            path = self.store / "completed" / "manual" / batch / "newdb.json"
            path.parent.mkdir(parents=True)
            path.write_text("{}")
        outcome, _ = self.run_import()
        self.assertEqual((len(outcome.warnings), self.bucket.downloads), (5, []))

    def test_a_manual_alpha_smoke_keeps_its_own_micro_row_beside_the_full_runs(self) -> None:
        """The smoke is one timed sample without a warm-up. It is another protocol than a full run, so it
        neither replaces a full row nor is replaced by one, whichever of them is newer."""
        # newdb: the smoke is the oldest record. otherdb: the smoke is the newest record.
        for system, meta, tag, smoke_day in (("newdb", NEW_DB, "a", "01"), ("otherdb", OTHER_DB, "b", "09")):
            # The same machine label and hardware as the smoke, with the standard 10 timed repetitions after 3 warm-ups.
            self.put("9001", "1", system, meta, [hashless_verbs(meta, f"bb_0000000{tag}", started="2026-12-03T12:00:00+00:00")])
            self.put(MANUAL, BATCH_B, system, meta, [hashless_verbs(meta, f"bb_1111111{tag}", started="2026-12-04T12:00:00+00:00", phase="prod")],
                     phase="prod")
            self.put(MANUAL, BATCH_A, system, meta, [smoke_verbs(meta, f"bb_2222222{tag}", started=f"2026-12-{smoke_day}T12:00:00+00:00")])
        outcome, out = self.run_import()
        self.assertEqual(outcome.built.verbs_excluded + outcome.built.macro_excluded, [],
                         "the validator of every verbs record accepts one repetition and no warm-up")
        self.assertEqual(outcome.built.campaigns, [], "the smoke adds no campaign and needs none")
        rows = {(record["system"], record["phase"], record["reps"], record["warmup"]): record["run_id"] for record in outcome.built.verbs}
        self.assertEqual(rows, {(meta["system"], *protocol): f"bb_{digit * 7}{tag}" for meta, tag in ((NEW_DB, "a"), (OTHER_DB, "b"))
                                for digit, protocol in (("0", ("alpha", 10, 3)), ("1", ("prod", 10, 3)), ("2", ("alpha", 1, 0)))})
        for record in outcome.built.verbs:
            if record["reps"] == 1:
                self.assertEqual([point["id"] for point in record["points"]], [f"{verb}:scale=1" for verb in VERBS])
                self.assertTrue(all((point["latency"]["n"], len(point["reps"]), point["params"]["rows"]) == (1, 1, 1) for point in record["points"]),
                                "the page keeps the one sample and the recorded one-row setting of every point")
                self.assertTrue((out / record["source"]).is_file())

    def test_the_output_directory_must_be_new_or_empty(self) -> None:
        out = self.root / "busy"
        out.mkdir()
        (out / "index.html").write_text("ui")
        with self.assertRaisesRegex(ImportFailed, "not empty"):
            import_results.run(self.bucket, self.state, str(self.live), out)
        self.assertEqual((out / "index.html").read_text(), "ui")

    def test_the_command_reports_the_change_as_a_step_output(self) -> None:
        self.put("9001", "1", "newdb", NEW_DB, hashless_campaign(NEW_DB, campaign_head("1a2b3c4d")))
        output, out = self.root / "github-output", self.root / "cli-out"
        arguments = ["--bucket-dir", str(self.store), "--live", str(self.live), "--state", str(self.state.root), "--output", str(output)]
        self.assertEqual(import_results.main([*arguments, "--out", str(out)]), 0)
        self.assertEqual(output.read_text(), "changed=true\n")
        self.publish(out)
        self.assertEqual(import_results.main([*arguments, "--out", str(self.root / "cli-out-2")]), 0)
        self.assertEqual(output.read_text(), "changed=true\nchanged=false\n")
        (self.live / "macro-data.js").write_text("garbage")
        self.assertEqual(import_results.main([*arguments, "--out", str(self.root / "cli-out-3")]), 1)


class HashlessContract(unittest.TestCase):
    """The digest-free records are checked against their own schema, with no digest required or accepted."""

    def setUp(self) -> None:
        self.board = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.board)
        self.systems = {"newdb": NEW_DB}

    def write(self, record: dict) -> Path:
        path = self.board / relative_name("newdb", record)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(record))
        return path

    def test_macro_records(self) -> None:
        campaign, attempt, *_ = hashless_campaign(NEW_DB, campaign_head("1a2b3c4d"))
        self.assertEqual(validate_campaign(self.write(campaign), self.board, self.systems), [])
        self.assertEqual(validate(self.write(attempt), self.board, self.systems), [])
        self.assertTrue(validate(self.write(attempt), self.board), "the installed engine does not know this system")
        bad = {
            "a lock digest": {"lock_sha256": "4" * 64},
            "a producer outcome": {"outcome": {"status": "verified", "reasons": [], "elapsed_sec": 1, "setup_sec": 1, "completion_sec": 1}},
            "a source digest": {"source": {**attempt["source"], "source_sha256": "1" * 64}},
            "a config digest": {"config": {**attempt["config"], "config_sha256": "1" * 64}},
            "an unknown phase": {"phase": "local"},
            "a dirty source": {"source": {**attempt["source"], "dirty": "no"}},
            "another producer commit": {"source": {**attempt["source"], "commit": ENGINE_B}},
            "another system's identity": {"system": "OtherDB"},
        }
        for name, changes in bad.items():
            with self.subTest(name):
                self.assertTrue(validate(self.write({**attempt, **changes}), self.board, self.systems), name)
        with self.subTest("no phase"):
            self.assertTrue(validate(self.write({k: v for k, v in attempt.items() if k != "phase"}), self.board, self.systems))
        with self.subTest("a campaign lock digest"):
            self.assertTrue(validate_campaign(self.write({**campaign, "lock_sha256": "4" * 64}), self.board, self.systems))

    def test_verbs_records(self) -> None:
        record = hashless_verbs(NEW_DB, "bb_0a0a0a0a")
        self.assertEqual(verbs.validate_verbs(self.write(record), self.board, self.systems), [])
        self.assertTrue(verbs.validate_verbs(self.write(record), self.board), "the installed engine does not know this system")
        bad = {
            "a producer outcome": {"outcome": {"status": "verified", "reasons": []}},
            "a lock digest": {"lock_sha256": "0" * 64},
            "a source digest": {"source": {**record["source"], "source_sha256": "1" * 64}},
            "sources changed during the run": {"source": {**record["source"], "changed_during_run": True}},
            "an unknown phase": {"phase": "staging"},
            "another producer commit": {"engine": {**record["engine"], "commit": ENGINE_B}},
            "a child past its deadline": {"timed_out": True},
            "another grid": {"expected_points": record["expected_points"][:-1]},
        }
        for name, changes in bad.items():
            with self.subTest(name):
                self.assertTrue(verbs.validate_verbs(self.write({**record, **changes}), self.board, self.systems), name)

    def test_dataops_records(self) -> None:
        record = hashless_dataops(NEW_DB, "bb_0d0d0d0d")
        self.assertEqual(dataops.validate_dataops(self.write(record), self.board, self.systems), [])
        self.assertTrue(dataops.validate_dataops(self.write(record), self.board), "the installed engine does not know this system")
        bad = {
            "a producer outcome": {"outcome": {"status": "verified", "reasons": []}},
            "an unknown phase": {"phase": "staging"},
            "another producer commit": {"engine": {**record["engine"], "commit": ENGINE_B}},
            "sources changed during the run": {"source": {**record["source"], "changed_during_run": True}},
            "a child past its deadline": {"timed_out": True},
        }
        for name, changes in bad.items():
            with self.subTest(name):
                self.assertTrue(dataops.validate_dataops(self.write({**record, **changes}), self.board, self.systems), name)

    def test_importer_publishes_cloud_dataops_with_evidence(self) -> None:
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        store, live, out = root / "bucket", root / "site", root / "out"
        store.mkdir()
        live.mkdir()
        record = hashless_dataops(NEW_DB, "bb_0e0e0e0e", phase="prod", engine=ENGINE_A)
        rel = relative_name("newdb", record)
        payload_path = store / "runs" / MANUAL / BATCH_A / "newdb" / rel
        payload_path.parent.mkdir(parents=True, exist_ok=True)
        payload_path.write_text(json.dumps(record))
        marker_path = store / "completed" / MANUAL / BATCH_A / "newdb.json"
        marker_path.parent.mkdir(parents=True, exist_ok=True)
        marker_path.write_text(json.dumps({"phase": "prod", "system": "newdb", "meta": NEW_DB,
                                           "engine_sha": ENGINE_A, "files": [rel]}))
        outcome = import_results.run(DirectoryBucket(store), State(root / "state"), str(live), out)
        self.assertTrue(outcome.changed)
        self.assertEqual([row["source"] for row in outcome.built.dataops], [rel])
        self.assertEqual(outcome.built.dataops[0]["phase"], "prod")
        self.assertIn(rel, outcome.sent)
        self.assertTrue((out / rel).is_file())
        constants = import_results.index_constants((out / "data.js").read_text())
        self.assertEqual([row["source"] for row in constants["dataOps"]], [rel])
        self.assertIn(rel, import_results.linked_records({"data.js": (out / "data.js").read_bytes()}))


class S3(unittest.TestCase):
    """The aws CLI calls the importer makes, against a stand-in aws on PATH."""

    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.calls = self.root / "calls"
        (self.root / "bin").mkdir()
        aws = self.root / "bin" / "aws"
        aws.write_text(
            "#!/bin/bash\n"
            f"printf '%s\\n' \"$*\" >> '{self.calls}'\n"
            "case \"$2\" in\n"
            "  list-objects-v2) printf '%s' \"$FAKE_LISTING\" ;;\n"
            "  get-object) [ \"$6\" != missing ] || { echo 'NoSuchKey' >&2; exit 254; }; printf 'body of %s' \"$6\" > \"$7\" ;;\n"
            "esac\n"
        )
        aws.chmod(0o755)
        patched = {"PATH": f"{self.root / 'bin'}{os.pathsep}{os.environ['PATH']}"}
        self.environment = unittest.mock.patch.dict(os.environ, patched)
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def test_listing_and_download(self) -> None:
        bucket = S3Bucket("results")
        with unittest.mock.patch.dict(os.environ, {"FAKE_LISTING": '["completed/1/1/dolt.json", "completed/2/1/dolt.json"]'}):
            self.assertEqual(bucket.keys("completed/"), ["completed/1/1/dolt.json", "completed/2/1/dolt.json"])
        with unittest.mock.patch.dict(os.environ, {"FAKE_LISTING": "null\n"}):
            self.assertEqual(bucket.keys("completed/"), [], "an empty prefix lists as null")
        target = self.root / "object.json"
        bucket.download("runs/1/1/dolt/dolt/macro/20261201/bb_00000001.json", target)
        self.assertEqual(target.read_text(), "body of runs/1/1/dolt/dolt/macro/20261201/bb_00000001.json")
        with self.assertRaisesRegex(import_results.BucketError, "NoSuchKey"):
            bucket.download("missing", self.root / "absent.json")
        calls = self.calls.read_text().splitlines()
        self.assertEqual(calls[0], "s3api list-objects-v2 --bucket results --prefix completed/ --query Contents[].Key --output json")
        self.assertEqual(calls[2], f"s3api get-object --bucket results --key runs/1/1/dolt/dolt/macro/20261201/bb_00000001.json {target}")

    def test_a_bucket_that_cannot_be_listed_fails_the_import(self) -> None:
        with unittest.mock.patch.object(S3Bucket, "keys", side_effect=import_results.BucketError("AccessDenied")):
            with self.assertRaisesRegex(ImportFailed, "cannot list the completed markers: AccessDenied"):
                import_results.run(S3Bucket("results"), State(self.root / "state"), str(self.root), self.root / "out")
        self.assertFalse((self.root / "out").exists())


class Live(unittest.TestCase):
    def test_the_published_site_is_read_over_http(self) -> None:
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        (root / "data.js").write_text("const site = {};\n")

        class Quiet(SimpleHTTPRequestHandler):
            def log_message(self, *args: object) -> None:
                """Keep the request log out of the test output."""

        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(root)))
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}/"
        try:
            self.assertEqual(import_results.read_live(base, "data.js"), b"const site = {};\n")
            self.assertIsNone(import_results.read_live(base, "macro-data.js"), "a site without the file is a new host")
        finally:
            server.shutdown()
            thread.join()
            server.server_close()
        with self.assertRaisesRegex(ImportFailed, "cannot read"):
            import_results.read_live(base, "data.js")


if __name__ == "__main__":
    unittest.main()
