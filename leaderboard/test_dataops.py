"""Data-operation lane: throughput arithmetic, the record contract, the runner's
lifecycle with a fake child, and the site. No database needed."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import dblib.result_pb2 as rslt
from dblib.result_collector import ResultCollector

from leaderboard import dataops, runtime, site
from leaderboard.connector import load_system, system_dir
from leaderboard.dataops import Call, classify, point_problems, summarize_point
from leaderboard.test_site import Board

CALLS = 10


SIZE = 4 * 2**20  # the database's storage before the first call, in bytes


def overlapping_calls(clients: int, calls: int = CALLS, latency: float = 0.1, failed: int = 0, grow: int = 0) -> list[Call]:
    """Every client issues its calls back to back from time zero, so the clients overlap fully.
    A lone client also has storage readings: each call grows the database by ``grow`` bytes."""
    rows = [Call(True, latency, 100.0 + index * latency, 100.0 + (index + 1) * latency,
                 SIZE + index * grow if clients == 1 else 0, SIZE + (index + 1) * grow if clients == 1 else 0)
            for _ in range(clients) for index in range(calls)]
    return [Call(False, call.latency, call.start, call.end) if index < failed else call for index, call in enumerate(rows)]


def engine_summary(calls: list[Call], interval: float) -> dict:
    ok = sum(call.ok for call in calls)
    return {"total_ops": ok, "failed_ops": len(calls) - ok, "elapsed_time": interval, "throughput": ok / interval,
            "wall_time": interval + 0.5}


def point(operation: str = "point_read", clients: int = 4, interval: float = 1.01, failed: int = 0, grow: int = 0,
          scope: str | None = "database") -> dict:
    calls = overlapping_calls(clients, failed=failed, grow=grow)
    return summarize_point(operation, clients, CALLS, 100, calls, interval, engine_summary(calls, interval), scope)


class Throughput(unittest.TestCase):
    def test_overlapping_clients_divide_by_wall_clock_time_not_by_summed_latency(self):
        measured = point(clients=4, interval=1.01)
        self.assertEqual((measured["successful"], measured["failed"], measured["intended"]), (40, 0, 40))
        self.assertAlmostEqual(measured["summed_latency_sec"], 4.0)  # four clients, one second each
        self.assertAlmostEqual(measured["raw"]["span_sec"], 1.0)
        self.assertAlmostEqual(measured["throughput_ops_per_sec"], 40 / 1.01)
        self.assertNotAlmostEqual(measured["throughput_ops_per_sec"], 40 / measured["summed_latency_sec"])
        self.assertEqual(point_problems(measured, CALLS), [])

    def test_one_client_latency_and_range_size_are_recorded(self):
        measured = point(operation="range_update", clients=1, interval=1.02)
        self.assertEqual(measured["range_size"], 100)
        self.assertEqual(measured["latency"]["n"], 10)
        self.assertAlmostEqual(measured["latency"]["p50"], 0.1)
        self.assertIsNone(point(operation="point_read")["range_size"])
        self.assertEqual(point_problems(measured, CALLS), [])

    def test_mean_and_median_come_from_the_same_successful_samples(self):
        calls = [Call(True, latency, 100.0 + index, 100.5 + index) for index, latency in enumerate([0.1] * 9 + [1.9])]
        calls.append(Call(False, 30.0, 110.0, 110.5))  # a failed call is not a latency sample
        measured = summarize_point("point_read", 1, 11, 100, calls, 11.0, engine_summary(calls, 11.0))
        self.assertEqual(measured["samples_sec"], [0.1] * 9 + [1.9])
        self.assertAlmostEqual(measured["latency"]["p50"], 0.1)
        self.assertAlmostEqual(measured["latency"]["mean"], 0.28)
        self.assertEqual(point_problems(measured, 11), [])
        for reason, changed in (("mean or median latency is not that of its samples", {"latency": {**measured["latency"], "mean": 0.1}}),
                                ("one latency sample per successful call", {"samples_sec": measured["samples_sec"][:-1]})):
            with self.subTest(reason):
                self.assertTrue(any(reason in problem for problem in point_problems({**measured, **changed}, 11)))

    def test_storage_change_is_signed_measured_zero_or_not_measured(self):
        grown = point(operation="point_update", clients=1, interval=1.02, grow=4096)
        self.assertEqual(grown["storage"], {"scope": "database", "n": 10, "p50": 4096, "min": 4096, "max": 4096})
        shrunk = point(operation="point_update", clients=1, interval=1.02, grow=-512)
        self.assertEqual((shrunk["storage"]["p50"], shrunk["storage"]["min"]), (-512, -512))
        zero = point(operation="point_read", clients=1, interval=1.02)
        self.assertEqual((zero["storage"]["p50"], zero["storage"]["n"]), (0, 10), "a measured zero is a measurement")
        project = point(operation="point_update", clients=1, interval=1.02, grow=8192, scope="project")
        self.assertEqual(project["storage"], {"scope": "project", "n": 10, "p50": 8192, "min": 8192, "max": 8192})
        self.assertIsNone(point(clients=4)["storage"], "several clients: a change cannot be attributed to one call")
        self.assertIsNone(point(clients=1, interval=1.02, scope=None)["storage"], "an unknown scope is not a measurement")
        self.assertIsNone(point(clients=1, interval=1.02, scope="cluster")["storage"], "an invalid scope is not a measurement")
        unread = [Call(True, 0.1, 100.0, 100.1)] * CALLS  # the engine took no storage reading
        self.assertIsNone(summarize_point("point_read", 1, CALLS, 100, unread, 1.02, engine_summary(unread, 1.02), "database")["storage"])
        for candidate in (grown, shrunk, zero, project):
            self.assertEqual(point_problems(candidate, CALLS), [])
        attributed = {**point(clients=4), "storage": grown["storage"]}
        self.assertTrue(any("storage change is malformed or attributed to several clients" in problem
                            for problem in point_problems(attributed, CALLS)))
        bad_scope = {**project, "storage": {**project["storage"], "scope": "cluster"}}
        self.assertTrue(any("storage change is malformed or attributed to several clients" in problem
                            for problem in point_problems(bad_scope, CALLS)))

    def test_failed_calls_are_counted_and_leave_the_throughput_to_successful_calls(self):
        measured = point(clients=4, failed=3)
        self.assertEqual((measured["successful"], measured["failed"]), (37, 3))
        self.assertAlmostEqual(measured["throughput_ops_per_sec"], 37 / 1.01)
        self.assertEqual(point_problems(measured, CALLS), [])
        self.assertEqual(classify([measured], ["point_read:clients=4"], CALLS, exit_code=0, timed_out=False),
                         {"status": "verified", "reasons": []})

    def test_numbers_that_disagree_with_the_raw_counts_are_problems(self):
        good = point(clients=4)
        cases = {
            "throughput is not successful calls per second": {**good, "throughput_ops_per_sec": 40 / good["summed_latency_sec"]},
            "successful calls disagree with the raw rows": {**good, "raw": {**good["raw"], "ok_calls": 39}},
            "successful calls disagree with the raw rows or the engine summary": {**good, "engine": {**good["engine"], "total_ops": 41}},
            "records 40 successful and 2 failed calls of 40 intended": {**good, "failed": 2},
            "intends 44 calls, not 4 clients x 10": {**good, "intended": 44},
            "outside the 1.01 s timed interval": {**good, "raw": {**good["raw"], "span_sec": 4.0}},
            "has no timed interval from the engine": {**good, "interval_sec": 4.0},
            "latency quantiles do not cover its successful calls": {**good, "latency": {**good["latency"], "n": 12}},
            "is malformed": {**good, "successful": "40"},
        }
        for reason, changed in cases.items():
            with self.subTest(reason):
                self.assertTrue(any(reason in problem for problem in point_problems(changed, CALLS)),
                                point_problems(changed, CALLS))

    def test_a_call_that_failed_before_it_was_timed_does_not_distort_the_point(self):
        ok = overlapping_calls(1)[:9]
        # A call that failed while connecting has a row without timestamps.
        unclocked = [*ok, Call(False, 0.0, 0.0, 0.0)]
        measured = summarize_point("point_read", 1, CALLS, 100, unclocked, 1.02, engine_summary(unclocked, 1.02), "database")
        self.assertAlmostEqual(measured["raw"]["span_sec"], 0.9)
        self.assertEqual((measured["successful"], measured["failed"], measured["raw"]["failed_calls"]), (9, 1, 1))
        self.assertEqual(point_problems(measured, CALLS), [])
        # A call that raised before it reached the database left no row; the engine counted it.
        raised = summarize_point("point_read", 1, CALLS, 100, ok, 1.02, {**engine_summary(ok, 1.02), "failed_ops": 1}, "database")
        self.assertEqual((raised["successful"], raised["failed"], raised["raw"]["failed_calls"]), (9, 1, 0))
        self.assertEqual(point_problems(raised, CALLS), [])
        # One call inside one clock tick has a zero span and is still a measurement.
        single = [Call(True, 0.001, 100.0, 100.0)]
        instant = summarize_point("point_read", 1, 1, 100, single, 0.01, engine_summary(single, 0.01), "database")
        self.assertEqual(point_problems(instant, 1), [])

    def test_a_point_must_name_its_own_operation_and_agree_with_every_count(self):
        good = point(clients=1, interval=1.02, grow=4096)
        cases = {
            "does not name its own operation and client count": {"operation": "range_update"},
            "does not name its own operation and client count ": {"id": "point_read:clients=8"},
            "failed calls disagree with the raw rows or the engine summary": {"raw": {**good["raw"], "failed_calls": 99}},
            "failed calls disagree with the raw rows or the engine summary ": {"engine": {**good["engine"], "failed_ops": 3}},
            "summed latency is not the sum of its samples": {"summed_latency_sec": None},
            "summed latency is not the sum of its samples ": {"summed_latency_sec": 99.0},
            "storage change is malformed": {"storage": {**good["storage"], "min": float("-inf"), "max": float("inf")}},
        }
        for reason, changed in cases.items():
            with self.subTest(reason):
                problems = point_problems({**good, **changed}, CALLS)
                self.assertTrue(any(reason.strip() in problem for problem in problems), problems)

    def test_zero_success_failed_point_validates_without_erasing_neighbors_and_missing_point_fails(self):
        calls = overlapping_calls(1, failed=CALLS)
        empty = summarize_point("point_update", 1, CALLS, 100, calls, 1.0, engine_summary(calls, 1.0), "database")
        self.assertIsNone(empty["latency"])
        self.assertIsNone(empty["throughput_ops_per_sec"])
        self.assertIsNone(empty["storage"])
        self.assertEqual(empty["samples_sec"], [])
        self.assertEqual((empty["successful"], empty["failed"]), (0, CALLS))
        self.assertEqual(point_problems(empty, CALLS), [])
        neighbor = point("point_read", clients=1, interval=1.02)
        self.assertEqual(
            classify([neighbor, empty], ["point_read:clients=1", "point_update:clients=1"], CALLS, exit_code=0, timed_out=False),
            {"status": "verified", "reasons": []},
        )
        for label, bad in (
            ("non-null latency", {**empty, "latency": {}}),
            ("non-null throughput", {**empty, "throughput_ops_per_sec": 0.0}),
            ("non-null storage", {**empty, "storage": {"scope": "database", "n": 1, "p50": 0, "min": 0, "max": 0}}),
            ("non-empty samples", {**empty, "samples_sec": [0.1]}),
            ("engine total_ops mismatch", {**empty, "engine": {**empty["engine"], "total_ops": 1}}),
            ("engine failed_ops mismatch", {**empty, "engine": {**empty["engine"], "failed_ops": CALLS - 1}}),
        ):
            with self.subTest(label):
                self.assertTrue(point_problems(bad, CALLS), label)
        missing = classify([], ["point_read:clients=1"], CALLS, exit_code=0, timed_out=False)
        self.assertEqual((missing["status"], missing["reasons"]), ("unverified", ["missing 1 expected point(s): point_read:clients=1"]))
        self.assertEqual(classify([], ["point_read:clients=1"], CALLS, exit_code=1, timed_out=False)["status"], "failed")

    def test_classify_rejects_non_string_point_id_without_crashing(self):
        bad = {**point(clients=1, interval=1.02), "id": ["point_read:clients=1"]}
        result = classify([bad], ["point_read:clients=1"], CALLS, exit_code=0, timed_out=False)
        self.assertEqual(result["status"], "unverified")
        self.assertTrue(any("string id" in reason for reason in result["reasons"]), result["reasons"])


def record(**changes) -> dict:
    operations, clients = list(dataops.OPERATIONS), [1, 4]
    return {
        "suite": dataops.DATAOPS_SUITE, "run_id": "bb_0123abcd", "system": "Dolt", "machine": "box", "date": "2026-11-27",
        "started": "2026-11-27T12:00:00+00:00", "version": "2.4.2",
        "workload": {"dataset": dataops.DATASET, "table": dataops.TABLE, "operations": operations, "clients": clients,
                     "range_size": 100, "calls_per_client": CALLS, "warmup_calls_per_client": 2},
        "exit_code": 0, "timed_out": False, "outcome": {"status": "verified", "reasons": []},
        "cleanup": {"status": "verified", "detail": "clean"}, "server": {"started_here": True, "stop": "stopped"},
        "points": [point(operation, count) for operation in operations for count in clients],
        "source": {"commit": "0" * 40, "dirty": False, "changed_during_run": False},
        "engine": {"name": "db-fork", "version": "0.2.0", "url": "https://github.com/branch-bench/BranchBench2.git", "commit": "2" * 40},
        "python": "3.13.14", "platform": "Darwin 27.0.0 arm64",
        "environment": {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30}, "execution_profile": "local_single_host",
        **changes,
    }


class Contract(Board):
    def write_dataops(self, payload: dict, system: str = "dolt_mysql", day: str = "20261127") -> Path:
        path = self.board / system / "dataops" / day / f"{payload['run_id']}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload))
        return path

    def test_a_consistent_record_is_valid_and_carries_no_content_digest(self):
        path = self.write_dataops(record())
        self.assertEqual(dataops.validate_dataops(path, self.board), [])
        self.assertNotIn("sha256", json.dumps(record()))
        project_points = [point(op, count, scope="project") for op in dataops.OPERATIONS for count in (1, 4)]
        project_path = self.write_dataops(record(run_id="bb_0123abce", points=project_points))
        self.assertEqual(dataops.validate_dataops(project_path, self.board), [])
        for extra in ({"native_only": False}, {"native_only": None}):
            with self.subTest(extra=extra):
                p = self.write_dataops(record(run_id="bb_0123abcf", **extra))
                self.assertEqual(dataops.validate_dataops(p, self.board), [])
        # A 0-success failed point validates cleanly and keeps all neighboring points in build_dataops.
        zero_calls = overlapping_calls(1, failed=CALLS)
        zero_point = summarize_point("point_update", 1, CALLS, 100, zero_calls, 1.0, engine_summary(zero_calls, 1.0), "database")
        mixed_points = [zero_point if pt["id"] == "point_update:clients=1" else pt for pt in record()["points"]]
        mixed_path = self.write_dataops(record(run_id="bb_0123abd0", machine="box-mixed", points=mixed_points))
        self.assertEqual(dataops.validate_dataops(mixed_path, self.board), [])
        entries, excluded = dataops.build_dataops(self.board)
        self.assertEqual(excluded, [])
        mixed_entry = next(e for e in entries if e["run_id"] == "bb_0123abd0")
        self.assertEqual(len(mixed_entry["points"]), 8)
        self.assertEqual(mixed_entry["tags"], load_system("dolt_mysql")["tags"])

    def test_bad_records_are_rejected_with_their_reason(self):
        good = record()
        slow = {**good["points"][1], "throughput_ops_per_sec": 1.0}
        cases = {
            "suite must be": {"suite": "verbs-1"},
            "system must match": {"system": "Doltgres"},
            "child process did not exit cleanly": {"exit_code": 1},
            "cleanup.status must be 'verified'": {"cleanup": {"status": "failed", "detail": "left behind"}},
            "server lifecycle": {"server": {"started_here": True, "stop": "failed"}},
            "source provenance must be a clean commit": {"source": {**good["source"], "dirty": True}},
            "engine.commit is not a full git SHA": {"engine": {**good["engine"], "commit": "main"}},
            "workload must name": {"workload": {**good["workload"], "table": "customer"}},
            "missing 1 expected point(s): range_update:clients=4": {"points": good["points"][:-1]},
            "throughput is not successful calls per second": {"points": [good["points"][0], slow, *good["points"][2:]]},
            "range size differs from the workload": {"points": [{**good["points"][0], "range_size": 100}, *good["points"][1:]]},
            "outcome is not verified": {"outcome": {"status": "unverified", "reasons": ["tracked sources changed during the run"]}},
            "native_only must be false or null": {"native_only": True},
            "native_only must be false or null ": {"native_only": 0},
            "native_only must be false or null  ": {"native_only": "false"},
            "string id": {"points": [{**good["points"][0], "id": ["point_read:clients=1"]}, *good["points"][1:]]},
            "environment must hold cpu, cpus and memory_bytes, each known or null": {
                "environment": {"cpu": 123, "cpus": "8", "memory_bytes": -1}},
        }
        for reason, changes in cases.items():
            with self.subTest(reason):
                problems = dataops.validate_dataops(self.write_dataops(record(**changes)), self.board)
                self.assertTrue(any(reason.strip() in problem for problem in problems), problems)
        other = self.board / "dolt_mysql" / "dataops" / "20261127" / "bb_ffffffff.json"
        other.write_text(json.dumps(record()))
        self.assertEqual(dataops.validate_dataops(other, self.board), ["run_id does not match filename"])
        for day, date in (("99999999", "9999-99-99"), ("20261127", "2026----1127")):
            with self.subTest(day=day, date=date):
                problems = dataops.validate_dataops(self.write_dataops(record(date=date), day=day), self.board)
                self.assertIn("date does not match a real YYYYMMDD folder", problems)

    def test_a_symlinked_record_is_never_read_or_listed(self):
        real = self.write_dataops(record())
        outside = self.board.parent / f"{self.board.name}-outside.json"
        outside.write_text(json.dumps(record(run_id="bb_00000009")))
        self.addCleanup(outside.unlink)
        link = real.with_name("bb_00000009.json")
        link.symlink_to(outside)
        self.assertEqual(dataops.validate_dataops(link, self.board), [f"{link}: reached through a symlink"])
        entries, excluded = dataops.build_dataops(self.board)
        self.assertEqual(([entry["run_id"] for entry in entries], excluded), (["bb_0123abcd"], []))
        self.assertFalse((site.assemble("local", self.board) / link.relative_to(self.board)).exists(),
                         "the site builds and copies no file for the symlink")

    def test_the_newest_record_of_a_configuration_is_built_and_invalid_files_are_excluded(self):
        self.write_dataops(record())
        self.write_dataops(record(run_id="bb_00000002", started="2026-11-28T09:00:00+00:00", date="2026-11-28",
                                  environment={"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30 + 12288}),
                           day="20261128")
        self.write_dataops(record(run_id="bb_00000005", version="2.5.0", started="2026-11-28T10:00:00+00:00", date="2026-11-28"), day="20261128")
        self.write_dataops(record(run_id="bb_00000003", machine="other-box"))
        self.write_dataops(record(run_id="bb_00000004", exit_code=1))
        entries, excluded = dataops.build_dataops(self.board)
        self.assertEqual(sorted((entry["machine"], entry["version"], entry["run_id"]) for entry in entries),
                         [("box", "2.4.2", "bb_00000002"), ("box", "2.5.0", "bb_00000005"), ("other-box", "2.4.2", "bb_00000003")])
        self.assertEqual([entry["source"] for entry in excluded], ["dolt_mysql/dataops/20261127/bb_00000004.json"])
        self.assertIn("child process did not exit cleanly", excluded[0]["reason"])

    def test_only_the_local_site_carries_the_lane(self):
        """The Alpha worker does not transport these records yet, and publish.json does not name them."""
        source = self.write_dataops(record()).relative_to(self.board).as_posix()
        for phase, carried in (("local", True), ("alpha", False), ("prod", False)):
            with self.subTest(phase):
                target = site.assemble(phase, self.board)
                data = (target / "data.js").read_text()
                self.assertEqual("bb_0123abcd" in data, carried)
                self.assertIn("const dataOps = ", data)
                self.assertEqual((target / source).is_file(), carried)


class Lifecycle(unittest.TestCase):
    """dataops.run with the server, connector and child replaced; the files the child leaves are the engine's."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.board = self.root / "leaderboard"
        self.board.mkdir()
        (self.root / "uv.lock").write_text("fixture\n")
        (self.root / "pyproject.toml").write_text("# fixture\n")
        (self.board / ".gitignore").write_text(".runs/\n")
        self.git("init", "-q")
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        self.server = mock.Mock(needs_psql=False, environment=())
        self.server.scope.return_value = {"host": "127.0.0.1", "port": 1}
        self.server.exists.return_value = False
        self.server.version.return_value = "2.4.2"
        runs = self.board / ".runs"

        def start(sysdir, env):
            runs.mkdir(exist_ok=True)
            (runs / "dolt_mysql.pid").write_text(f"{os.getpid()}\n")

        self.failed_calls = 0
        self.skip: set[str] = set()
        self.exit_code = 0
        for target, attr, value in ((runtime, "ROOT", self.root), (runtime, "BOARD", self.board), (runtime, "RUNS", runs),
                                    (dataops, "ROOT", self.root), (dataops, "DATAOPS_RUNS", runs / "dataops"),
                                    (runtime, "start_server", mock.Mock(side_effect=start)),
                                    (runtime, "lifecycle", mock.Mock(return_value=True)),
                                    (dataops, "load_connector", mock.Mock(return_value=self.server)),
                                    (dataops.run_macro, "port_answers", mock.Mock(return_value=False)),
                                    (dataops.run_macro, "pid_alive", mock.Mock(return_value=False)),
                                    (dataops.verbs, "launch_verbs_child", mock.Mock(side_effect=self.fake_child))):
            patch = mock.patch.object(target, attr, value)
            patch.start()
            self.addCleanup(patch.stop)

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), "-c", "user.name=Test", "-c", "user.email=t@example.invalid", *args],
                              check=True, capture_output=True, text=True).stdout.strip()

    def fake_child(self, command, *, cwd, env, timeout=None):
        """Leave what microbench.runner2 leaves: one result file and one summary per point."""
        value = lambda flag: command[command.index(flag) + 1]
        outdir, database, calls = Path(value("--outdir")), value("--database"), int(value("--calls"))
        self.assertTrue(runtime.journal("dolt_mysql").exists(), "the journal exists while the child runs")
        (outdir / dataops.LANE_FILE).write_text(json.dumps({"storage_scope": "database"}))
        for operation in value("--operations").split(","):
            for clients in map(int, value("--clients").split(",")):
                if dataops.point_id(operation, clients) in self.skip:
                    continue
                run_id = f"{database}_{operation}_c{clients}"
                collector = ResultCollector(run_id=run_id, output_dir=str(outdir))
                collector.set_context(table_name=dataops.TABLE, table_schema="", initial_db_size=0, seed=1)
                rows = overlapping_calls(clients, calls, failed=self.failed_calls, grow=8192)
                for row in rows:
                    collector.emit(rslt.OpType.EXEC, status=rslt.OpStatus.OK if row.ok else rslt.OpStatus.FAILED,
                                   latency=row.latency, start_time=row.start, end_time=row.end,
                                   disk_size_before=row.storage_before, disk_size_after=row.storage_after)
                    collector.emit(rslt.OpType.READ, status=rslt.OpStatus.OK, latency=row.latency, start_time=row.start, end_time=row.end)
                collector.write_to_parquet(append=False)
                summary = engine_summary(rows, calls * 0.1 + 0.01)
                (outdir / f"{run_id}_{dataops.OPERATIONS[operation]}_threads{clients}_summary.json").write_text(json.dumps(summary))
        return subprocess.CompletedProcess(command, self.exit_code, stdout="ok\n")

    def run_lane(self, **kwargs) -> int:
        return dataops.run("dolt_mysql", "box", self.board, calls=CALLS, warmup=2, clients=[1, 4], **kwargs)

    def published(self) -> dict:
        [path] = (self.board / "dolt_mysql" / "dataops").rglob("bb_*.json")
        self.path = path
        return json.loads(path.read_text())

    def test_a_run_publishes_a_verified_record_that_validates_and_builds(self):
        self.assertEqual(self.run_lane(), 0)
        data = self.published()
        self.assertEqual(data["outcome"], {"status": "verified", "reasons": []})
        self.assertIs(data["native_only"], False)
        self.assertEqual([p["id"] for p in data["points"]], dataops.expected_points(dataops.OPERATIONS, [1, 4]))
        four = next(p for p in data["points"] if p["id"] == "range_read:clients=4")
        self.assertEqual((four["successful"], four["failed"], four["range_size"]), (40, 0, 100))
        self.assertAlmostEqual(four["throughput_ops_per_sec"], 40 / 1.01)  # the read rows inside each call are not calls
        self.assertEqual(data["workload"]["warmup_calls_per_client"], 2)
        one = next(p for p in data["points"] if p["id"] == "range_read:clients=1")
        self.assertEqual(one["storage"], {"scope": "database", "n": 10, "p50": 8192, "min": 8192, "max": 8192})
        self.assertIsNone(four["storage"])
        self.assertEqual((len(four["samples_sec"]), four["latency"]["n"]), (40, 40))
        self.assertAlmostEqual(four["latency"]["mean"], 0.1)
        self.assertEqual((data["cleanup"]["status"], data["server"]), ("verified", {"started_here": True, "stop": "stopped"}))
        self.assertEqual(data["source"], {"commit": self.git("rev-parse", "HEAD"), "dirty": False, "changed_during_run": False})
        self.assertEqual(dataops.validate_dataops(self.path, self.board), [])
        entries, excluded = dataops.build_dataops(self.board)
        self.assertEqual(([entry["run_id"] for entry in entries], excluded), ([data["run_id"]], []))
        self.assertFalse(runtime.journal("dolt_mysql").exists(), "the journal is gone after verified cleanup")
        runtime.lifecycle.assert_called_once_with(system_dir("dolt_mysql"), "stop", mock.ANY)
        self.assertEqual(self.git("status", "--porcelain", "--", *runtime.CODE_PATHS), "", "the record does not dirty the sources")

    def test_failed_calls_stay_in_a_verified_record(self):
        self.failed_calls = 3
        self.assertEqual(self.run_lane(operations=["point_update"]), 0)
        points = self.published()["points"]
        self.assertEqual([(p["successful"], p["failed"]) for p in points], [(7, 3), (37, 3)])

    def test_a_missing_point_or_a_failed_child_is_published_and_not_verified(self):
        self.skip = {"range_update:clients=4"}
        self.assertEqual(self.run_lane(), 1)
        data = self.published()
        self.assertEqual(data["outcome"], {"status": "unverified", "reasons": ["missing 1 expected point(s): range_update:clients=4"]})
        self.assertIn("missing 1 expected point(s)", "; ".join(dataops.validate_dataops(self.path, self.board)))

    def test_uncommitted_sources_and_an_answering_port_stop_the_run_before_anything_starts(self):
        (self.board / "dataops.py").write_text("# edited\n")
        with self.assertRaisesRegex(dataops.RunError, "uncommitted changes"):
            self.run_lane()
        self.git("add", ".")
        self.git("commit", "-qm", "edit")
        with mock.patch.object(dataops.run_macro, "port_answers", return_value=True), \
                self.assertRaisesRegex(dataops.RunError, "a server already answers"):
            self.run_lane()
        runtime.start_server.assert_not_called()
        self.assertFalse((self.board / "dolt_mysql").exists())

    def test_invalid_selections_are_refused(self):
        for kwargs, reason in (({"operations": ["insert"]}, "--operations"), ({"deadline_min": 0}, "--deadline-min"),
                               ({"range_size": 0}, "--range-size")):
            with self.subTest(reason), self.assertRaisesRegex(dataops.RunError, reason):
                self.run_lane(**kwargs)
        with self.assertRaisesRegex(dataops.RunError, "--clients"):
            dataops.run("dolt_mysql", "box", self.board, clients=[4, 4])
        with mock.patch.dict(os.environ, {"DBFORK_NATIVE_ONLY": "1"}):
            with self.assertRaisesRegex(dataops.RunError, "DBFORK_NATIVE_ONLY"):
                self.run_lane()
        runtime.start_server.assert_not_called()


if __name__ == "__main__":
    unittest.main()
