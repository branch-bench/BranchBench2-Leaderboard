"""Imported engine runs: what is listed, what is said about it, and where it is shown."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import pyarrow as pa
import pyarrow.parquet as pq

from leaderboard import imported, runtime, serve, site
from leaderboard.test_site import Board
from leaderboard.validate_macro import classify, evidence_problems, worker_time_bucket


def summary(backend: str = "DOLT_MYSQL", scenario: str = "ops_agent", **changes) -> dict:
    """An engine summary as an older engine wrote it: no work counters and no provenance."""
    return {
        "run_id": f"macro_{scenario}_{backend.lower()}", "backend": backend, "scenario": scenario, "status": "completed",
        "elapsed_sec": 550.25, "max_runtime_sec": 14400, "timed_out": False, "seed": 42, "native_only": False,
        "setup": {"setup_sec": 33.1, "schema_failed": [], "seed_commit": "OK"},
        "invariants": {"enabled": True, "checked": 2, "passed": 2, "failed": 0, "not_applicable": 0, "all_passed": True,
                       "results": [{"name": "S5.1", "passed": True, "detail": ""}, {"name": "S5.2", "passed": True, "detail": ""}]},
        "op_status_counts": {"BRANCH": {"ok": 8, "unsupported": 0, "failed": 0}, "EXEC": {"ok": 40, "unsupported": 0, "failed": 7}},
        "unsupported_ops": [], "metrics": {"incidents": 1}, **changes,
    }


class Archive(Board):
    def write_summary(self, raw, backend: str = "dolt_mysql", name: str | None = None, folder: str = "macro_20261110") -> Path:
        stem = name or (raw["run_id"] if isinstance(raw, dict) else "macro_bad")
        path = self.board / "archive" / "macro" / folder / backend / f"{stem}_e2e_stats.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(raw if isinstance(raw, str) else json.dumps(raw))
        return path

    def test_a_run_is_listed_as_recorded_and_never_as_a_leaderboard_result(self):
        source = self.write_summary(summary()).relative_to(self.board).as_posix()
        self.write_summary(summary("NEWDB", "rl_env"), backend="newdb")
        runs, excluded = imported.build_archive(self.board)
        self.assertEqual(excluded, [])
        known, unknown = runs
        self.assertEqual({key: known[key] for key in ("archive", "source", "backend", "folder", "system", "scenario", "elapsed_sec")},
                         {"archive": "macro_20261110", "source": source, "backend": "DOLT_MYSQL", "folder": "dolt_mysql",
                          "system": "Dolt", "scenario": "ops_agent", "elapsed_sec": 550.25})
        self.assertEqual((unknown["folder"], unknown["system"]), (None, "NEWDB"), "an unknown backend keeps its recorded name")
        self.assertEqual(known["unverified"][0], imported.NO_PROVENANCE)
        self.assertIn("logical work counters are missing, negative or expect no work", known["unverified"])
        # Nothing was added to the evidence: no work counters, no version, no hardware.
        self.assertNotIn("work", known["evidence"])
        self.assertFalse({"version", "environment", "engine", "machine"} & set(known), known.keys())
        child = {"exit_code": 0, "ended": "exited", "error": None, "deadline_sec": 1, "log_tail": ""}
        self.assertEqual(classify(known["evidence"], child)[0], "unverified", "the leaderboard's own rules do not verify it")

    def test_a_complete_summary_still_has_no_provenance(self):
        complete = summary(work={"expected": 8, "succeeded": 8, "failed": 0, "skipped": 0}, worker_errors=[],
                           failed_verbs={"expected": {}, "unexpected": {}}, commit_ref_fallbacks=0,
                           op_status_counts={"BRANCH": {"ok": 8, "unsupported": 0, "failed": 0, "ok_seconds": 0.4}})
        self.write_summary(complete)
        [run] = imported.build_archive(self.board)[0]
        self.assertEqual(run["unverified"], [imported.NO_PROVENANCE])

    def test_unreadable_invalid_and_symlinked_summaries_are_not_listed(self):
        good = self.write_summary(summary())
        self.write_summary("{not json", name="macro_broken")
        self.write_summary(summary(scenario="unknown_agent"), name="macro_unknown")
        self.write_summary(summary(elapsed_sec=-1), name="macro_negative")
        self.write_summary(summary(invariants=None), name="macro_no_checks")
        outside = self.board.parent / f"{self.board.name}-summary.json"
        outside.write_text(json.dumps(summary("DOLT", "rl_env")))
        self.addCleanup(outside.unlink)
        good.with_name("macro_link_e2e_stats.json").symlink_to(outside)
        (self.board / "archive" / "macro" / "macro_20261110" / "dolt_mysql" / "notes.json").write_text("{}")
        runs, excluded = imported.build_archive(self.board)
        self.assertEqual([run["source"] for run in runs], [good.relative_to(self.board).as_posix()])
        reasons = {Path(item["source"]).name: item["reason"] for item in excluded}
        self.assertEqual(sorted(reasons), ["macro_broken_e2e_stats.json", "macro_negative_e2e_stats.json",
                                           "macro_no_checks_e2e_stats.json", "macro_unknown_e2e_stats.json"])
        self.assertIn("unreadable engine summary", reasons["macro_broken_e2e_stats.json"])
        self.assertIn("unknown scenario 'unknown_agent'", reasons["macro_unknown_e2e_stats.json"])
        self.assertIn("elapsed_sec is not a non-negative finite number", reasons["macro_negative_e2e_stats.json"])
        self.assertIn("invariant summary is missing or malformed", reasons["macro_no_checks_e2e_stats.json"])

    def test_only_the_local_site_lists_the_archive_with_its_original_file(self):
        source = self.write_summary(summary()).relative_to(self.board).as_posix()
        bad = self.write_summary("{not json", name="macro_broken").relative_to(self.board).as_posix()
        for phase, listed in (("local", True), ("alpha", False), ("prod", False)):
            with self.subTest(phase):
                target = self.assemble(phase)
                data = self.read(target)
                self.assertEqual([run["source"] for run in data["macroArchive"]], [source] if listed else [])
                self.assertEqual((target / source).is_file(), listed)
                self.assertEqual(data["macroCampaigns"], [], "an imported run is never a campaign")
                self.assertEqual([item["source"] for item in data["macroExcluded"]], [bad] if listed else [])
        self.assertEqual((self.site / "local" / source).read_bytes(), (self.board / source).read_bytes())

    def test_an_archive_on_the_board_does_not_dirty_a_run(self):
        self.assertIn(":!leaderboard/archive/*", runtime.CODE_PATHS)

    def test_the_local_server_serves_only_archive_summaries(self):
        source = self.write_summary(summary()).relative_to(self.board).as_posix()
        self.assemble("local")
        (self.site / "local" / "archive" / "macro" / "macro_20261110" / "dolt_mysql" / "trace.parquet").write_bytes(b"trace")
        with mock.patch.object(site, "SITE", self.site), mock.patch.object(serve.Handler, "phase", "local"):
            server = ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            self.addCleanup(thread.join, 5)
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            origin = f"http://127.0.0.1:{server.server_port}"
            with urllib.request.urlopen(f"{origin}/{source}") as response:
                self.assertEqual(json.loads(response.read())["run_id"], "macro_ops_agent_dolt_mysql")
            for refused in ("archive/macro/macro_20261110/dolt_mysql/trace.parquet", "archive/macro/../../publish.json"):
                with self.subTest(refused), self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(f"{origin}/{refused}")
                self.assertEqual(error.exception.code, 404)

    def _write_trace(self, summary_path: Path, rows: list[dict], *, schema: pa.Schema | None = None) -> Path:
        parquet_path = summary_path.with_name(summary_path.name.removesuffix("_e2e_stats.json") + ".parquet")
        table = pa.Table.from_pylist(rows, schema=schema) if schema is not None else pa.Table.from_pylist(rows)
        pq.write_table(table, parquet_path)
        return parquet_path

    def test_archive_preserves_storage_and_filters_implementation_to_branch_verbs(self):
        raw = summary(
            "NEON",
            "ops_agent",
            implementation={
                "verbs": {
                    "branch": "native", "commit": "native", "diff": "simulated", "log": "simulated",
                    "merge": "simulated", "rebase": "simulated", "revert": "simulated",
                    "reset": "native", "delete": "native", "commit_refs": "native", "multi_ref_exec": "unsupported",
                },
                "notes": {"branch": "POST /branches", "log": "bookkeeping", "commit_refs": "lsn"},
            },
            storage={
                "unit": "bytes",
                "scope": "project",
                "points": {"after_setup": 145743872, "after_workflow": 158507008, "after_gc": 158507008, "after_cleanup": 0},
                "gc": {"status": "UNSUPPORTED", "latency_sec": 0.0, "error": "neon does not support gc"},
            },
        )
        self.write_summary(raw, backend="neon")
        [run] = imported.build_archive(self.board)[0]
        ev = run["evidence"]
        self.assertEqual(ev["storage"]["unit"], "bytes")
        self.assertEqual(ev["storage"]["scope"], "project")
        self.assertEqual(ev["storage"]["points"]["after_setup"], 145743872)
        self.assertEqual(ev["storage"]["points"]["after_workflow"], 158507008)
        self.assertEqual(ev["storage"]["gc"]["status"], "UNSUPPORTED")
        self.assertEqual(
            set(ev["implementation"]["verbs"]),
            {"branch", "commit", "diff", "merge", "rebase", "revert", "reset", "delete"},
        )
        self.assertEqual(ev["implementation"]["notes"], {"branch": "POST /branches"})
        self.assertNotIn("worker_time", ev, "without a sibling parquet trace, worker_time stays absent")
        self.assertFalse(any("storage" in p or "implementation" in p for p in evidence_problems(ev)))

    def test_archive_computes_worker_time_from_sibling_parquet_using_breakdown_rules(self):
        rows = [
            # Branch ops (all 11 branch op_names)
            {"op_name": "BRANCH", "label": "work", "latency": 0.1},
            {"op_name": "CONNECT", "label": "work", "latency": 0.2},
            {"op_name": "COMMIT", "label": "work", "latency": 0.3},
            {"op_name": "DIFF", "label": "work", "latency": 0.4},
            {"op_name": "SCHEMA_DIFF", "label": "work", "latency": 0.5},
            {"op_name": "MERGE", "label": "work", "latency": 0.6},
            {"op_name": "REBASE", "label": "work", "latency": 0.7},
            {"op_name": "RESET", "label": "work", "latency": 0.8},
            {"op_name": "REVERT", "label": "work", "latency": 0.9},
            {"op_name": "LOG", "label": "work", "latency": 1.0},
            {"op_name": "DELETE", "label": "work", "latency": 1.1},
            # Ordinary data ops
            {"op_name": "READ", "label": "work", "latency": 2.0},
            {"op_name": "UPDATE", "label": "work", "latency": 3.0},
            # Excluded rows (EXEC, invariant, API_RETRY_WAIT)
            {"op_name": "EXEC", "label": "work", "latency": 99.0},
            {"op_name": "EXEC", "label": "spine", "latency": 88.0},
            {"op_name": "READ", "label": "invariant", "latency": 77.0},
            {"op_name": "API_RETRY_WAIT", "label": "retry", "latency": 66.0},
            {"op_name": "API_RETRY_WAIT", "label": "spine", "latency": 55.0},
            # Spine-labeled branch ops (counted in spine_sec, never branch_sec or data_sec)
            {"op_name": "CONNECT", "label": "spine", "latency": 12.5},
            {"op_name": "COMMIT", "label": "spine_update", "latency": 8.0},
            # Spine SQL traffic (non-EXEC, non-API_RETRY_WAIT statements counted in spine_sec)
            {"op_name": "INSERT", "label": "spine", "latency": 4.0},
            {"op_name": "UPDATE", "label": "spine_update", "latency": 1.5},
        ]
        # Non-S5 (dev_agent) and S5 (ops_agent) both keep data_sec strictly to non-spine agent SQL
        # so the breakdown chart adds spine_sec once for ops_agent without double-counting.
        dev_path = self.write_summary(summary("DOLT_MYSQL", "dev_agent"))
        dev_parquet = self._write_trace(dev_path, rows)
        ops_path = self.write_summary(summary("DOLT_MYSQL", "ops_agent"))
        self._write_trace(ops_path, rows)

        direct = imported.parquet_worker_time(dev_parquet)
        self.assertIsNotNone(direct)
        self.assertAlmostEqual(direct["spine_sec"], 26.0)
        self.assertEqual(worker_time_bucket("CONNECT", "spine"), "spine_sec")
        self.assertEqual(worker_time_bucket("CONNECT", "work"), "branch_sec")
        self.assertEqual(worker_time_bucket("READ", "work"), "data_sec")
        self.assertIsNone(worker_time_bucket("EXEC", "spine"))
        self.assertIsNone(worker_time_bucket("API_RETRY_WAIT", "spine"))
        self.assertIsNone(worker_time_bucket("READ", "invariant"))
        self.assertIsNone(worker_time_bucket(123, "work"))
        self.assertEqual(worker_time_bucket("READ", ["unhashable"]), "data_sec")

        by_scenario = {run["scenario"]: run for run in imported.build_archive(self.board)[0]}
        dev_wt = by_scenario["dev_agent"]["evidence"]["worker_time"]
        self.assertAlmostEqual(dev_wt["branch_sec"], 6.6)
        self.assertAlmostEqual(dev_wt["data_sec"], 5.0)
        self.assertAlmostEqual(dev_wt["total_sec"], 11.6)
        self.assertAlmostEqual(dev_wt["spine_sec"], 26.0)

        ops_wt = by_scenario["ops_agent"]["evidence"]["worker_time"]
        self.assertAlmostEqual(ops_wt["branch_sec"], 6.6)
        self.assertAlmostEqual(ops_wt["data_sec"], 5.0)
        self.assertAlmostEqual(ops_wt["total_sec"], 11.6)
        self.assertAlmostEqual(ops_wt["spine_sec"], 26.0)

        for run in by_scenario.values():
            self.assertFalse(any("worker_time" in p for p in evidence_problems(run["evidence"])))

        # Local site assembly includes worker_time in macro-data.js without copying the .parquet file.
        local = self.assemble("local")
        self.assertFalse(any(f.endswith(".parquet") for f in self.files(local)))

    def test_summary_problems_guards_unhashable_scenario_unsupported_ops_and_workflow_supported(self):
        self.assertEqual(imported.summary_problems(summary(workflow_supported=True)), [])
        self.assertEqual(imported.summary_problems(summary(workflow_supported=False)), [])

        missing_unsupported = summary()
        del missing_unsupported["unsupported_ops"]
        bad_cases = (
            ("list scenario", summary(scenario=["ops_agent"]), "unknown scenario"),
            ("dict scenario", summary(scenario={"name": "ops_agent"}), "unknown scenario"),
            ("missing unsupported_ops", missing_unsupported, "unsupported_ops"),
            ("string unsupported_ops", summary(unsupported_ops="MERGE"), "unsupported_ops"),
            ("non-string unsupported_ops item", summary(unsupported_ops=[123]), "unsupported_ops"),
            ("string workflow_supported", summary(workflow_supported="false"), "workflow_supported"),
            ("int workflow_supported", summary(workflow_supported=1), "workflow_supported"),
            ("null workflow_supported", summary(workflow_supported=None), "workflow_supported"),
        )
        for name, candidate, expected in bad_cases:
            with self.subTest(name):
                problems = imported.summary_problems(candidate)
                self.assertTrue(any(expected in problem for problem in problems), problems)

    def test_archive_leaves_worker_time_absent_on_missing_corrupt_incomplete_or_symlinked_parquet(self):
        missing = self.write_summary(summary("DOLT_MYSQL", "rl_env"), name="macro_missing")
        corrupt = self.write_summary(summary("DOLT_MYSQL", "context_mgmt"), name="macro_corrupt")
        corrupt.with_name("macro_corrupt.parquet").write_bytes(b"not a parquet file")
        no_cols = self.write_summary(summary("DOLT_MYSQL", "multi_agent"), name="macro_nocols")
        self._write_trace(no_cols, [{"op_name": "BRANCH", "latency": 0.5}])
        bad_lat = self.write_summary(summary("DOLT_MYSQL", "data_agent"), name="macro_badlat")
        self._write_trace(bad_lat, [{"op_name": "BRANCH", "label": "work", "latency": "oops"}])
        linked = self.write_summary(summary("DOLT_MYSQL", "ops_agent"), name="macro_linked")
        outside = self.board.parent / f"{self.board.name}-outside.parquet"
        pq.write_table(pa.Table.from_pylist([{"op_name": "BRANCH", "label": "work", "latency": 0.5}]), outside)
        self.addCleanup(outside.unlink)
        linked.with_name("macro_linked.parquet").symlink_to(outside)

        runs, excluded = imported.build_archive(self.board)
        self.assertEqual(excluded, [])
        self.assertEqual(len(runs), 5)
        for run in runs:
            with self.subTest(source=run["source"]):
                self.assertNotIn("worker_time", run["evidence"])
        self.assertTrue(missing.is_file())
