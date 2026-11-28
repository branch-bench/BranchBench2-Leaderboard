"""Imported engine runs: what is listed, what is said about it, and where it is shown."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from leaderboard import imported, runtime, serve, site
from leaderboard.test_site import Board
from leaderboard.validate_macro import classify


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
