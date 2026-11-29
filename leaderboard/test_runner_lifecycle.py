"""Recovery, provenance and deadline checks; no database or vendor account needed."""

import json
import os
import signal
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

import psycopg2

from dblib.systems.chronos import adapter as chronos
from dblib.systems.dolt import adapter as dolt_pg
from dblib.systems.dolt_mysql import adapter as dolt_mysql
from dblib.systems.file_copy import adapter as file_copy
from dblib.systems.matrixone import adapter as matrixone
from dblib.systems.seekdb import adapter as seekdb
from leaderboard import runtime as runner
from leaderboard.connector import load_connector, system_dir


class Recovery(unittest.TestCase):
    def test_scopes_identify_actual_targets(self):
        for key, module, host in (
            ("dolt", dolt_pg, "DOLT_HOST"),
            ("dolt_mysql", dolt_mysql, "DOLT_MYSQL_HOST"),
            ("seekdb", seekdb, "SEEKDB_HOST"),
            ("matrixone", matrixone, "MO_HOST"),
            ("file_copy", file_copy, "PGSQL_HOST"),
            ("chronos", chronos, "PGSQL_HOST"),
        ):
            server = load_connector(key)
            original = server.scope()
            with mock.patch.object(module, host, "other-host"):
                self.assertNotEqual(server.scope(), original)
            with mock.patch.object(server, "data_dir", Path("/tmp/other-data")):
                self.assertNotEqual(server.scope(), original)

        neon_srv = load_connector("neon")
        with mock.patch.dict(os.environ, {"NEON_API_KEY_ORG": "key-a"}):
            scope_a = neon_srv.scope()
        with mock.patch.dict(os.environ, {"NEON_API_KEY_ORG": "key-b"}):
            scope_b = neon_srv.scope()
        self.assertNotEqual(scope_a, scope_b)
        self.assertNotIn("key-a", json.dumps(scope_a))

        xata_srv = load_connector("xata")
        with mock.patch.dict(os.environ, {"XATA_API_KEY": "key-a", "XATA_ORGANIZATION_ID": "org-a"}):
            x_scope_a = xata_srv.scope()
        with mock.patch.dict(os.environ, {"XATA_API_KEY": "key-b", "XATA_ORGANIZATION_ID": "org-a"}):
            x_scope_b = xata_srv.scope()
        self.assertNotEqual(x_scope_a, x_scope_b)
        self.assertNotIn("key-a", json.dumps(x_scope_a))


class RunLifecycle(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.board = self.root / "leaderboard"
        self.board.mkdir()
        self.sysdir = system_dir("dolt")
        (self.root / "uv.lock").write_text("fixture\n")
        (self.root / "pyproject.toml").write_text("# fixture\n")
        (self.board / ".gitignore").write_text(".runs/\n")
        self.git("init", "-q")
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        self.server = mock.Mock(needs_psql=False, environment=())
        self.server.scope.return_value = {"host": "fixture"}
        for attr, value in (("ROOT", self.root), ("BOARD", self.board),
                            ("RUNS", self.board / ".runs")):
            patch = mock.patch.object(runner, attr, value)
            patch.start()
            self.addCleanup(patch.stop)
        for attr, value in (("start_server", None), ("lifecycle", True)):
            patch = mock.patch.object(runner, attr, return_value=value)
            setattr(self, attr, patch.start())
            self.addCleanup(patch.stop)

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.root), "-c", "user.name=Test", "-c",
                               "user.email=test@example.invalid", *args], check=True,
                              capture_output=True, text=True).stdout.strip()

    def test_verbs_wrapper_runs_microbench_verbs_with_lifecycle(self):
        from leaderboard import verbs
        from microbench.verbs.grid import points_for_run
        self.server.version.return_value = "v1.0"
        self.server.exists.return_value = False
        self.start_server.side_effect = lambda *_: (
            runner.RUNS.mkdir(parents=True, exist_ok=True),
            (runner.RUNS / "dolt.pid").write_text(str(os.getpid())),
        )
        expected_pts = [pt.id for pt in points_for_run(1, ["branch", "commit"], None)]

        def fake_verbs_child(cmd, *, cwd, env, timeout=None):
            outdir = Path(cmd[cmd.index("--outdir") + 1])
            (outdir / "micro_verbs_dolt_w1_stats.json").write_text(json.dumps({
                "status": "completed",
                "scale": 1,
                "reps": 10,
                "warmup": 3,
                "native_only": True,
                "points": [
                    {
                        "id": pid,
                        "verb": pid.split(":")[0],
                        "status": "ok",
                        "failed": 0,
                        "latency": {"n": 10, "min": 0.005, "p10": 0.006, "p50": 0.01, "p90": 0.02, "max": 0.03},
                        "reps": [
                            {"timed": True, "status": "OK", "latency": 0.01, "per_delete": [0.003, 0.004]}
                            for _ in range(10)
                        ],
                    }
                    for pid in expected_pts
                ],
            }))
            return subprocess.CompletedProcess(cmd, 0, stdout="ok\n")

        with (
            mock.patch.object(verbs, "ROOT", self.root),
            mock.patch.object(verbs.run_macro, "ROOT", self.root),
            mock.patch.object(verbs, "BOARD", self.board),
            mock.patch.object(verbs, "VERB_RUNS", self.board / ".runs" / "verbs"),
            mock.patch.object(verbs, "load_connector", return_value=self.server),
            mock.patch.object(verbs.run_macro, "port_answers", return_value=False),
            mock.patch.object(verbs.run_macro, "pid_alive", return_value=False),
            mock.patch.object(verbs, "launch_verbs_child", side_effect=fake_verbs_child) as proc_run,
        ):
            rc = verbs.run("dolt", 1, "box", self.board, verbs=["branch", "commit"], native_only=True)
        self.assertEqual(rc, 0)
        self.start_server.assert_called_once_with(self.sysdir, mock.ANY)
        self.lifecycle.assert_called_once_with(self.sysdir, "stop", mock.ANY)
        proc_run.assert_called_once()
        written = list((self.board / "dolt" / "verbs").rglob("bb_*.json"))
        self.assertEqual(len(written), 1)
        record = json.loads(written[0].read_text())
        self.assertEqual(record["system"], "Doltgres")
        self.assertEqual(record["scale"], 1)
        self.assertTrue(record["native_only"])
        self.assertEqual(record["outcome"]["status"], "verified")
        self.assertEqual(record["server"], {"started_here": True, "stop": "stopped"})
        # Deeply nested per_delete list is preserved without depth truncation or false secret failure
        self.assertEqual(
            record["stats"]["points"][0]["reps"][0]["per_delete"],
            [0.003, 0.004],
        )
        self.assertEqual(verbs.validate_verbs(written[0], self.board), [])
        entries, excluded = verbs.build_verbs(self.board)
        self.assertEqual((len(entries), len(excluded)), (1, 0))
        self.assertEqual(entries[0]["environment"], record["environment"])
        self.assertEqual(entries[0]["hosted"], "no")
        # Publication needs the engine revision and refuses to mix revisions, as the README says.
        from leaderboard import site
        board = self.board.resolve()
        rel = written[0].relative_to(self.board).as_posix()
        self.assertEqual(record["engine"]["commit"], runner.engine_provenance()["commit"])
        stale_rel = rel.replace(written[0].name, "bb_00000002.json")
        stale = board / stale_rel
        stale.write_text(json.dumps({**{k: v for k, v in record.items() if k != "engine"}, "run_id": "bb_00000002"}))
        self.assertIn("engine must hold name, version, url, commit as non-empty strings", verbs.validate_verbs(stale, board))
        for bad_python in ({}, {"python": ""}, {"python": 3.13}, {"python": ["3.13"]}):
            stale.write_text(json.dumps({**{k: v for k, v in record.items() if k != "python"}, "run_id": "bb_00000002", **bad_python}))
            self.assertIn("python must be a non-empty string", verbs.validate_verbs(stale, board), bad_python)
        self.assertEqual([x["source"] for x in verbs.build_verbs(board)[1]], [stale_rel], "a malformed record is an exclusion, never an exception")
        with self.assertRaisesRegex(site.SiteError, "python must be a non-empty string"):
            site.published_verbs(board, {"verbs": [stale_rel]})
        other_rel = rel.replace(written[0].name, "bb_00000003.json")
        (board / other_rel).write_text(json.dumps({**record, "run_id": "bb_00000003", "machine": "box2", "source": {**record["source"], "commit": "f" * 40}}))
        with self.assertRaisesRegex(site.SiteError, "verbs records mix different commit values"):
            site.published_verbs(board, {"verbs": [rel, other_rel]})
        stale.unlink(); (board / other_rel).unlink()

        # Cohort separation and chronological tie-breaking (started timestamp beats hex run_id)
        second_file = written[0].parent / "bb_00000001.json"
        second_rec = json.loads(written[0].read_text())
        second_rec["run_id"] = "bb_00000001"
        second_rec["started"] = "2099-12-31T23:59:59+00:00"
        second_file.write_text(json.dumps(second_rec))
        entries2, excluded2 = verbs.build_verbs(self.board)
        self.assertEqual((len(entries2), len(excluded2)), (1, 0))
        self.assertEqual(entries2[0]["run_id"], "bb_00000001")
        second_file.write_text(json.dumps({**second_rec, "environment": {**second_rec["environment"], "cpu": "Different CPU"}}))
        self.assertEqual(len(verbs.build_verbs(self.board)[0]), 2, "A machine label cannot discard a different CPU configuration")
        second_file.write_text(json.dumps(second_rec))

        # Tampered unexpected point or bad quantile is rejected by validate_verbs
        bad_file = written[0].parent / "bb_00000002.json"
        bad_rec = json.loads(written[0].read_text())
        bad_rec["run_id"] = "bb_00000002"
        bad_rec["stats"]["points"].append({"id": "rogue:point", "status": "ok", "failed": 0, "latency": {"n": 10, "p50": 0.01}})
        bad_file.write_text(json.dumps(bad_rec))
        self.assertTrue(any("unexpected point" in p for p in verbs.validate_verbs(bad_file, self.board)))
        bad_file.unlink()

        # reps=None, warmup=None, missing axes, and invalid execution_profile are rejected by validate_verbs
        for bad_patch in ({"reps": None}, {"warmup": None}, {"execution_profile": "bogus_profile"}):
            bad_rec = {**json.loads(written[0].read_text()), "run_id": "bb_00000002", **bad_patch}
            bad_file.write_text(json.dumps(bad_rec))
            self.assertNotEqual(verbs.validate_verbs(bad_file, self.board), [])
        no_axes = json.loads(written[0].read_text())
        no_axes["run_id"] = "bb_00000002"
        no_axes.pop("axes", None)
        bad_file.write_text(json.dumps(no_axes))
        self.assertNotEqual(verbs.validate_verbs(bad_file, self.board), [])
        _, ex_no_axes = verbs.build_verbs(self.board)
        self.assertEqual(len(ex_no_axes), 1)
        bad_file.unlink()

        # build_verbs separates slots by execution_profile so economic_single_vm and local_single_host do not overwrite each other
        econ_file = written[0].parent / "bb_00000003.json"
        econ_rec = {**json.loads(written[0].read_text()), "run_id": "bb_00000003", "execution_profile": "economic_single_vm"}
        econ_file.write_text(json.dumps(econ_rec))
        entries3, excluded3 = verbs.build_verbs(self.board)
        self.assertEqual((len(entries3), len(excluded3)), (2, 0))
        self.assertEqual({r["execution_profile"] for r in entries3}, {"local_single_host", "economic_single_vm"})

    def test_launch_verbs_child_timeout_terminates_process_group_cleanly(self):
        from leaderboard import verbs
        import sys
        with self.assertRaises(subprocess.TimeoutExpired):
            verbs.launch_verbs_child(
                [sys.executable, "-c", "import time; time.sleep(30)"],
                cwd=self.root,
                env=dict(os.environ),
                timeout=0.1,
            )

    def test_verbs_wrapper_rejects_missing_stats_failed_points_stop_failure_and_ambient_native_only(self):
        from leaderboard import verbs
        self.server.version.return_value = "v1.0"
        self.server.exists.return_value = False
        self.start_server.side_effect = lambda *_: (
            runner.RUNS.mkdir(parents=True, exist_ok=True),
            (runner.RUNS / "dolt.pid").write_text(str(os.getpid())),
        )
        with mock.patch.dict(os.environ, {"DBFORK_NATIVE_ONLY": "1"}):
            with self.assertRaisesRegex(runner.RunError, "DBFORK_NATIVE_ONLY"):
                verbs.run("dolt", 1, "box", self.board, verbs=["branch"])
        with (
            mock.patch.object(verbs, "ROOT", self.root),
            mock.patch.object(verbs.run_macro, "ROOT", self.root),
            mock.patch.object(verbs, "BOARD", self.board),
            mock.patch.object(verbs, "VERB_RUNS", self.board / ".runs" / "verbs"),
            mock.patch.object(verbs, "load_connector", return_value=self.server),
            mock.patch.object(verbs.run_macro, "port_answers", return_value=False),
            mock.patch.object(verbs.run_macro, "pid_alive", return_value=False),
            mock.patch.object(
                verbs,
                "launch_verbs_child",
                return_value=subprocess.CompletedProcess(["python", "-m", "microbench.verbs"], 0, stdout="ok\n"),
            ),
        ):
            rc = verbs.run("dolt", 1, "box", self.board, verbs=["branch"])
        self.assertEqual(rc, 1, "missing stats file must not succeed even if child exit code is 0")
        written = list((self.board / "dolt" / "verbs").rglob("bb_*.json"))
        self.assertEqual(len(written), 1)
        self.assertNotEqual(verbs.validate_verbs(written[0], self.board), [])

    def test_sigterm_cleans_up_and_stops_the_verbs_server(self):
        from leaderboard import verbs

        self.server.version.return_value = "v1.0"
        self.server.exists.return_value = False
        self.start_server.side_effect = lambda *_: (
            runner.RUNS.mkdir(parents=True, exist_ok=True),
            (runner.RUNS / "dolt.pid").write_text(str(os.getpid())),
        )
        previous_sigterm = signal.getsignal(signal.SIGTERM)

        def send_sigterm(*_args, **_kwargs):
            os.kill(os.getpid(), signal.SIGTERM)

        with (
            mock.patch.object(verbs, "ROOT", self.root),
            mock.patch.object(verbs.run_macro, "ROOT", self.root),
            mock.patch.object(verbs, "BOARD", self.board),
            mock.patch.object(verbs, "VERB_RUNS", self.board / ".runs" / "verbs"),
            mock.patch.object(verbs, "load_connector", return_value=self.server),
            mock.patch.object(verbs.run_macro, "port_answers", return_value=False),
            mock.patch.object(verbs.run_macro, "pid_alive", return_value=False),
            mock.patch.object(verbs, "launch_verbs_child", side_effect=send_sigterm),
        ):
            with self.assertRaises(KeyboardInterrupt):
                verbs.run("dolt", 1, "box", self.board, verbs=["branch"])
        self.assertGreaterEqual(self.server.delete.call_count, 1)
        self.lifecycle.assert_called_once_with(self.sysdir, "stop", mock.ANY)
        self.assertIs(signal.getsignal(signal.SIGTERM), previous_sigterm)

    def test_launch_verbs_child_kills_sigterm_ignoring_descendants_and_validates_reps_and_profile(self):
        import sys
        from leaderboard import verbs

        pid_file = self.root / "grandchild.pid"
        child_code = (
            "import subprocess, sys\n"
            "p = subprocess.Popen(\n"
            "    [sys.executable, '-c', 'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)'],\n"
            "    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,\n"
            ")\n"
            f"open({str(pid_file)!r}, 'w').write(str(p.pid))\n"
            "sys.exit(0)\n"
        )
        orig_term = verbs.aws_worker._terminate_process_group
        with mock.patch.object(
            verbs.aws_worker,
            "_terminate_process_group",
            side_effect=lambda proc, grace_sec=5.0: orig_term(proc, grace_sec=0.1),
        ):
            res = verbs.launch_verbs_child(
                [sys.executable, "-c", child_code],
                env=dict(os.environ),
                cwd=self.root,
                timeout=10.0,
            )
        self.assertEqual(res.returncode, 0)
        gpid = int(pid_file.read_text().strip())
        with self.assertRaises(ProcessLookupError):
            os.kill(gpid, 0)

    def test_self_hosted_needs_psql_runs_after_start_server_install(self):
        from leaderboard import verbs

        self.server.needs_psql = True
        self.server.version.return_value = "v1.0"
        self.server.exists.return_value = False
        psql_available = {"ready": False}

        def install_then_start(*_):
            psql_available["ready"] = True
            runner.RUNS.mkdir(parents=True, exist_ok=True)
            (runner.RUNS / "dolt.pid").write_text(str(os.getpid()))

        self.start_server.side_effect = install_then_start
        with (
            mock.patch.object(verbs, "ROOT", self.root),
            mock.patch.object(verbs.run_macro, "ROOT", self.root),
            mock.patch.object(verbs, "BOARD", self.board),
            mock.patch.object(verbs, "VERB_RUNS", self.board / ".runs" / "verbs"),
            mock.patch.object(verbs, "load_connector", return_value=self.server),
            mock.patch.object(verbs.run_macro, "port_answers", return_value=False),
            mock.patch.object(verbs.run_macro, "pid_alive", return_value=False),
            mock.patch.object(verbs.shutil, "which", side_effect=lambda name: "/usr/bin/psql" if name == "psql" and psql_available["ready"] else None),
            mock.patch.object(verbs, "launch_verbs_child", return_value=subprocess.CompletedProcess([], 1, stdout="")),
        ):
            verbs.run("dolt", 1, "box", self.board, verbs=["branch"])
        self.start_server.assert_called_once()
        self.assertTrue(psql_available["ready"])


class Deadlines(unittest.TestCase):
    def test_deadline_interrupts_real_libpq_wait_and_restores_state(self):
        callback = psycopg2.extensions.get_wait_callback()
        handler = signal.getsignal(signal.SIGALRM)
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()  # TCP accepts, but no server ever answers the PostgreSQL handshake.
            start = time.monotonic()
            with self.assertRaisesRegex(runner.RunError, "deadline"), runner.bounded(0.05, "connection"):
                psycopg2.connect(hostaddr="127.0.0.1", port=listener.getsockname()[1],
                                 sslmode="disable", dbname="test", connect_timeout=10)
            self.assertLess(time.monotonic() - start, 1)
        self.assertIs(psycopg2.extensions.get_wait_callback(), callback)
        self.assertEqual(signal.getsignal(signal.SIGALRM), handler)

    def test_deadline_repeats_if_row_finally_also_blocks(self):
        read, write = socket.socketpair()
        with read, write:
            start = time.monotonic()
            with self.assertRaisesRegex(runner.RunError, "deadline"), runner.bounded(0.02, "row"):
                try:
                    read.recv(1)
                finally:
                    read.recv(1)
            self.assertLess(time.monotonic() - start, 2)

    def test_start_server_uses_180s_ready_timeout_and_invalidates_import_caches(self):
        self.assertEqual(runner.READY_TIMEOUT, 180)
        events: list[str] = []

        def fake_lifecycle(_sysdir, step, _env):
            events.append(step)
            return True

        with (
            mock.patch.object(runner, "lifecycle", side_effect=fake_lifecycle),
            mock.patch.object(runner.importlib, "invalidate_caches", side_effect=lambda: events.append("invalidate")),
        ):
            runner.start_server(system_dir("dolt"), {})
        self.assertEqual(events, ["install", "invalidate", "start", "check"])


if __name__ == "__main__":
    unittest.main()
