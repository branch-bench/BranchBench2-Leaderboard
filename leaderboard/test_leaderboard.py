"""Checks for the leaderboard.

Run from the repository root: python -m unittest leaderboard.test_leaderboard
These tests need no database server.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from leaderboard import aws_worker
from leaderboard.build import build
from leaderboard.connector import (
    Connector,
    connector_names,
    load_connector,
    load_system,
    parse_system,
    system_catalog,
    system_dir,
    system_identity,
)
from leaderboard.run import RunError, clean_up, scrub
from leaderboard.validate import BOARD, SCHEMA_VERSION, sha256, validate
from leaderboard.verbs import VERBS_SUITE
from microbench.datagen import DynamicDataGenerator
from microbench.verbs.grid import BASE, VERBS, points_for_run

ENGINE = {"name": "db-fork", "version": "0.2.0", "url": "https://github.com/branch-bench/BranchBench2.git", "commit": "2" * 40}
ITEM_DDL = """CREATE TABLE item (
    i_id INT NOT NULL,
    i_im_id INT,
    i_name VARCHAR(24),
    i_price DECIMAL(5, 2),
    i_data VARCHAR(50),
    PRIMARY KEY (i_id)
);"""


class RowGenerator(unittest.TestCase):
    def test_generated_item_rows_fit_the_columns(self) -> None:
        gen = DynamicDataGenerator(ITEM_DDL)
        for _ in range(200):
            row = gen.generate_row()
            self.assertLessEqual(row["i_price"], 999.99)
            self.assertLessEqual(len(row["i_name"]), 24)
            self.assertLessEqual(len(row["i_data"]), 50)


class ResultFiles(unittest.TestCase):
    """The validator and the build, on a scratch copy of the board."""

    def setUp(self) -> None:
        self.board = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.board)
        shutil.copy(BOARD / "suite.json", self.board)
        self.suite = json.loads((BOARD / "suite.json").read_text())

    def payload(self, date: str = "2026-09-30", **changes) -> dict:
        meta = system_identity(load_system("dolt"))
        return {"schema_version": SCHEMA_VERSION, "run_id": "0123abcd", **meta, "date": date, "machine": "box",
                "version": "0.54.10", "suite": self.suite["suite"], "suite_sha256": sha256(BOARD / "suite.json"),
                "seed": self.suite["seed"], "commit": "0" * 40, "dirty": False,
                "dataset_sha256": self.suite["dataset"]["sha256"], "python": "3.13.14", "lock_sha256": "0" * 64,
                "engine": ENGINE, "provision_time": 0.07, "load_time": 2.3,
                "result": [[0.01] * self.suite["tries"] for _ in self.suite["rows"]], **changes}

    def write(self, payload: dict, day_dir: str = "20260930", system: str = "dolt") -> Path:
        path = self.board / system / "results" / day_dir / "box.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload))
        return path

    def test_valid_file_passes(self) -> None:
        self.assertEqual(validate(self.write(self.payload()), self.board), [])

    def test_recorded_host_environment_is_validated(self) -> None:
        environment = {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30}
        self.assertEqual(validate(self.write(self.payload(environment=environment)), self.board), [])
        for field, value in (("cpu", ""), ("cpus", True), ("cpus", -1), ("memory_bytes", 0)):
            with self.subTest(field=field, value=value):
                problems = validate(self.write(self.payload(environment={**environment, field: value})), self.board)
                self.assertTrue(any(f"environment.{field}" in problem for problem in problems))
        problems = validate(self.write(self.payload(environment={"cpus": 8})), self.board)
        self.assertIn("environment must hold cpu, cpus, and memory_bytes", problems)

    def test_bad_files_are_rejected(self) -> None:
        good = self.payload()["result"]
        cases = {  # label: file, date directory, the problem it must report
            "a short row": (self.payload(result=[good[0][:2], *good[1:]]), "20260930", "rows of 3 tries"),
            "a wrong suite digest": (self.payload(suite_sha256="0" * 64), "20260930", "suite_sha256 differs"),
            "a bad date directory": (self.payload(), "2026-09-30", "not a YYYYMMDD date"),
            "a boolean timing": (self.payload(result=[[True, 0.01, 0.01], *good[1:]]), "20260930", "every try"),
            "a secret-looking field": (self.payload(version="postgresql://u:pw@host/db"), "20260930", "credential"),
            "a capped run": (self.payload(max_batch=5), "20260930", "max_batch"),
            "a dirty run": (self.payload(dirty=True), "20260930", "uncommitted changes"),
            "a mock posing as a result": (self.payload(mock=True), "20260930", "unexpected keys"),
        }
        for label, (payload, day_dir, problem) in cases.items():
            with self.subTest(label):
                problems = validate(self.write(payload, day_dir), self.board)
                self.assertTrue(any(problem in p for p in problems), problems)

    def test_hosted_results_need_their_fields(self) -> None:
        def hosted(**changes) -> dict:
            meta = system_identity(load_system("neon"))
            return self.payload(**{**meta, "region": "aws-us-east-1", "rtt_ms": 12.5, "client_location": "US East",
                                   "service": {"region": "aws-us-east-1", "pg_version": 17}, **changes})

        self.assertEqual(validate(self.write(hosted(), system="neon"), self.board), [])
        cases = {  # label: file, system, the problem it must report
            "no round trip": ({k: v for k, v in hosted().items() if k != "rtt_ms"}, "neon", "missing keys"),
            "a service key outside the allowlist": (hosted(service={"api_hint": "x"}), "neon", "allowlist"),
            "hosted fields on a local system": (self.payload(region="us-east-1"), "dolt", "unexpected keys"),
        }
        for label, (payload, system, problem) in cases.items():
            with self.subTest(label):
                problems = validate(self.write(payload, system=system), self.board)
                self.assertTrue(any(problem in p for p in problems), problems)

    def test_newest_date_wins(self) -> None:
        self.write(self.payload("2026-09-29"), "20260929")
        self.write(self.payload(load_time=9.0))
        entries, excluded = build(self.board)
        self.assertEqual([(e["load_time"], e["source"]) for e in entries], [(9.0, "dolt/results/20260930/box.json")])
        self.assertEqual(excluded, [])

    def test_previous_suite_is_excluded(self) -> None:
        self.write(self.payload(suite="local-1", suite_sha256="0" * 64))
        entries, excluded = build(self.board)
        self.assertEqual(entries, [])
        self.assertIn("suite differs", excluded[0]["reason"])

    def test_newer_error_hides_older_result(self) -> None:
        self.write(self.payload("2026-09-29"), "20260929")
        self.write({"error": "RunError: server failed its check for 60 s"})
        entries, excluded = build(self.board)
        self.assertEqual(entries, [])
        self.assertEqual([e["reason"] for e in excluded], ["RunError: server failed its check for 60 s"])


class Runner(unittest.TestCase):
    def test_runner_has_no_personal_secret_manager_policy(self) -> None:
        forbidden = "bit" + "warden"
        self.assertNotIn(forbidden, (BOARD / "run.py").read_text(encoding="utf-8").lower())

    def test_unreadable_journal_is_reported_and_kept(self) -> None:
        with tempfile.TemporaryDirectory() as runs, mock.patch("leaderboard.run.RUNS", Path(runs)):
            journal = Path(runs) / "dolt.journal.json"
            journal.write_text('{"run_id": "1a2b')  # cut short by a kill mid-write
            self.assertIsInstance(clean_up("dolt", load_connector("dolt")), ValueError)
            self.assertTrue(journal.exists())

    def test_errors_never_carry_a_uri_password(self) -> None:
        self.assertEqual(scrub("connect failed: postgresql://owner:hunter2@ep-1.neon.tech/db?sslmode=require"),
                         "connect failed: postgresql://owner:***@ep-1.neon.tech/db?sslmode=require")


class Connectors(unittest.TestCase):
    def test_every_connector_in_the_repository_fills_the_contract(self) -> None:
        self.assertTrue(connector_names())
        self.assertEqual(connector_names(), list(system_catalog(runnable=True)))
        for name in connector_names():
            self.assertIsInstance(load_connector(name), Connector)
        with self.assertRaises(ValueError):
            load_connector("no_such_system")

    def test_registration_requires_metadata_and_engine_support(self) -> None:
        self.assertFalse((BOARD / "systems").exists())
        self.assertEqual(connector_names(), list(system_catalog(runnable=True)))
        self.assertIn("tiger", system_catalog())
        self.assertNotIn("tiger", connector_names())

    def test_engine_connector_uses_the_leaderboard_recovery_directory(self) -> None:
        from leaderboard import connector

        first = load_connector("file_copy")
        second = load_connector("file_copy")
        self.assertIsNot(first, second)
        self.assertEqual(first._prev_method_path(), connector.BOARD / ".runs" / "file_copy.prev_method")
        self.assertEqual(first._prev_method_path(), second._prev_method_path())

    def test_system_metadata_rejects_unsafe_or_ambiguous_fields(self) -> None:
        meta = load_system("dolt")
        for name in ("__proto__", "1db"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "invalid system key"):
                load_system(name)
        cases = (
            ({**meta, "credentials": ["SAFE", "BAD-NAME"]}, "environment variable names"),
            ({**meta, "credentials": ["SAME", "SAME"]}, "unique environment variable names"),
            ({**meta, "requirements": "line one\nline two"}, "printable text"),
        )
        for value, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                parse_system(json.dumps(value), Path("system.json"))

    def test_matrixone_start_relocates_mo_data_dir_and_keeps_launch_toml(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home = root / "home"
            mo_home = home / "mo" / "matrixone"
            (mo_home / "etc" / "launch").mkdir(parents=True)
            (mo_home / "etc" / "launch" / "launch.toml").write_text("# config\n")
            fake_bin = mo_home / "mo-service"
            fake_bin.write_text("#!/bin/bash\npwd > \"$MO_DATA_DIR/launched_from\"\necho \"$@\" > \"$MO_DATA_DIR/launched_args\"\n")
            fake_bin.chmod(0o755)
            board = root / "leaderboard"
            sysdir = system_dir("matrixone")
            mount_data = root / "mnt" / "nvme" / "mo" / "matrixone" / "mo-data"
            env = {
                "PATH": "/usr/bin:/bin",
                "HOME": str(home),
                "MO_DATA_DIR": str(mount_data),
                "DBFORK_STATE_DIR": str(board / ".runs"),
            }
            res = subprocess.run(["bash", str(sysdir / "start")], env=env, capture_output=True, text=True)
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertTrue((board / ".runs" / "matrixone.pid").is_file())
            self.assertTrue((mo_home / "mo-data").is_symlink())
            self.assertEqual((mo_home / "mo-data").resolve(), mount_data.resolve())
            # The start script launches the service in the background. On a busy machine its first write took up
            # to 2.3 s, so wait up to 10 s. The loop ends as soon as the file appears.
            deadline = time.monotonic() + 10
            while not (mount_data / "launched_args").is_file() and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertEqual((mount_data / "launched_args").read_text().strip(), "-launch ./etc/launch/launch.toml")

    def test_dolt_and_dolt_mysql_check_and_remove_dropped_databases_trash(self) -> None:
        for name in ("dolt", "dolt_mysql"):
            with self.subTest(name), tempfile.TemporaryDirectory() as tmp:
                srv = load_connector(name)
                trash = Path(tmp) / ".dolt_dropped_databases" / "bb_1234abcd"
                trash.mkdir(parents=True)
                conn = mock.MagicMock()
                cur = conn.cursor.return_value.__enter__.return_value
                cur.fetchone.return_value = None
                target = mock.patch.object(srv, "_admin", return_value=conn) if name == "dolt" else mock.patch("dblib.systems.dolt_mysql.connector.dolt_mysql.connect", return_value=conn)
                with mock.patch.object(srv, "data_dir", Path(tmp)), target, \
                        mock.patch("dblib.systems.dolt_mysql.connector.dolt_mysql.drop_database"):
                    self.assertTrue(srv.exists("bb_1234abcd"))
                    srv.delete("bb_1234abcd")
                    self.assertFalse(trash.exists())
                    self.assertFalse(srv.exists("bb_1234abcd"))


class AwsWorker(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.board = self.tmp / "leaderboard"
        self.runs = self.board / ".runs"
        shutil.copytree(
            BOARD,
            self.board,
            ignore=shutil.ignore_patterns(".runs", ".site", "results", "macro", "verbs"),
        )
        self.suite = json.loads((self.board / "suite.json").read_text())
        patch = mock.patch("leaderboard.aws_worker.resolve_shutdown_bin", return_value="/sbin/shutdown")
        patch.start()
        self.addCleanup(patch.stop)

    def _valid_micro_payload(
        self,
        system: str = "dolt",
        machine: str = "aws-box",
        scale: int = 1,
    ) -> dict:
        meta = load_system(system)
        expected = [point.id for point in points_for_run(scale)]
        return {
            "suite": VERBS_SUITE,
            "run_id": f"bb_{scale:08x}",
            "system": meta["system"],
            "scale": scale,
            "base": dict(BASE),
            "verbs": list(VERBS),
            "axes": None,
            "reps": 10,
            "warmup": 3,
            "expected_points": expected,
            "date": "2026-10-20",
            "started": "2026-10-20T12:00:00+00:00",
            "machine": machine,
            "version": "1.0.0",
            "execution_profile": "economic_single_vm",
            "native_only": False,
            "exit_code": 0,
            "timed_out": False,
            "outcome": {"status": "verified", "reasons": []},
            "cleanup": {"status": "verified", "detail": "clean"},
            "server": {"started_here": True, "stop": "stopped"},
            "stats": {
                "status": "completed",
                "scale": scale,
                "reps": 10,
                "warmup": 3,
                "native_only": False,
                "points": [
                    {
                        "id": point_id,
                        "verb": point_id.split(":", 1)[0],
                        "status": "unsupported",
                        "failed": 0,
                        "unsupported": "not implemented by test connector",
                    }
                    for point_id in expected
                ],
            },
            "source": {
                "commit": "0" * 40,
                "dirty": False,
                "changed_during_run": False,
                "source_sha256": "0" * 64,
            },
            "python": "3.13.14",
            "lock_sha256": "0" * 64,
            "engine": ENGINE,
        }

    def _write_valid_micro_payload(self, command: list[str]) -> Path:
        system = command[3]
        scale = int(command[command.index("--scale") + 1])
        path = self.board / system / "verbs" / "20261020" / f"bb_{scale:08x}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(self._valid_micro_payload(system, scale=scale)))
        return path

    def test_default_systems_come_from_the_runnable_catalog(self) -> None:
        """A newly merged runnable connector joins the default batch without a worker edit."""
        known = {"dolt": {"hosted": "no"}, "newdb": {"hosted": "no"}, "neon": {"hosted": "yes"}, "tiger": {"hosted": "yes"}}
        self.assertEqual(aws_worker.resolve_systems("", "all", "", known), ["dolt", "newdb"])
        self.assertEqual(aws_worker.resolve_systems("", "all", "US East", known), ["dolt", "newdb", "neon", "tiger"])
        self.assertEqual(aws_worker.resolve_systems("neon, dolt", "micro", "US East", known), ["neon", "dolt"])
        with self.assertRaisesRegex(RuntimeError, "require --client-location"):
            aws_worker.resolve_systems("neon", "all", "", known)

    def test_micro_lane_runs_the_paper_branch_operation_runner(self) -> None:
        commands: list[list[str]] = []

        def record_command(cmd, remaining, env):
            commands.append(cmd)
            self._write_valid_micro_payload(cmd)
            return 0, False, False

        rc = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt",
            board=self.board,
            runs_dir=self.runs,
            step_runner=record_command,
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )

        self.assertEqual(rc, 0)
        self.assertEqual({command[2] for command in commands}, {"leaderboard.verbs"})
        self.assertEqual(
            [int(command[command.index("--scale") + 1]) for command in commands],
            [1, 2, 4, 8],
        )

    def test_interruption_or_dirty_host_aborts_before_next_system(self) -> None:
        steps: list[str] = []

        def interrupt_step(cmd, remaining, env):
            steps.append(cmd[3])
            return 130, True, False

        rc = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt matrixone",
            board=self.board,
            runs_dir=self.runs,
            step_runner=interrupt_step,
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )
        self.assertEqual(rc, 130)
        self.assertEqual(steps, ["dolt"], "SIGINT (130) must abort the batch immediately")

        steps.clear()

        def leave_journal_step(cmd, remaining, env):
            steps.append(cmd[3])
            self._write_valid_micro_payload(cmd)
            (self.runs / f"{cmd[3]}.journal.json").write_text('{"name":"bb_1234abcd"}')
            return 0, False, False

        rc2 = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt matrixone",
            board=self.board,
            runs_dir=self.runs,
            step_runner=leave_journal_step,
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )
        self.assertEqual(rc2, 1)
        self.assertEqual(steps, ["dolt"], "leftover journal/server after a step must abort before next system")

    def test_poweroff_preflight_and_shutdown_failure_propagate_nonzero(self) -> None:
        steps: list[list[str]] = []

        # 1. sudo -n fails during preflight -> batch does not run any step
        rc_pre = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt",
            poweroff=True,
            board=self.board,
            runs_dir=self.runs,
            step_runner=lambda cmd, rem, env: (steps.append(cmd) or (0, False, False)),
            cmd_runner=lambda cmd, **kw: subprocess.CompletedProcess(cmd, 1, "", "sudo: a password is required"),
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )
        self.assertEqual(rc_pre, 1)
        self.assertEqual(steps, [])

        # 2. sudo -n -l succeeds with NOPASSWD in preflight, step succeeds, but shutdown -h now fails -> returns 1
        def step_ok(cmd, rem, env):
            self._write_valid_micro_payload(cmd)
            return 0, False, False

        def cmd_shutdown_fails(cmd, **kw):
            if "-l" in cmd:
                return subprocess.CompletedProcess(cmd, 0, "(ALL) NOPASSWD: /sbin/shutdown -h now\n", "")
            if any("shutdown" in str(c) for c in cmd):
                return subprocess.CompletedProcess(cmd, 1, "", "shutdown failed")
            return subprocess.CompletedProcess(cmd, 0, "", "")

        rc_shut = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt",
            poweroff=True,
            board=self.board,
            runs_dir=self.runs,
            step_runner=step_ok,
            cmd_runner=cmd_shutdown_fails,
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )
        self.assertEqual(rc_shut, 1)

        # 3. sudoers policies allowing only /usr/bin/id, PASSWD: /sbin/shutdown, non-root runas, other shutdown binary, or bare path are rejected
        for bad_stdout in (
            "User ubuntu may run the following commands:\n    (ALL) NOPASSWD: /usr/bin/id\n",
            "User ubuntu may run the following commands:\n    (ALL) NOPASSWD: /usr/bin/id, PASSWD: /sbin/shutdown\n",
            "(root) PASSWD: /sbin/shutdown -h now\n(backup) NOPASSWD: /sbin/shutdown -h now\n",
            "(root) PASSWD: /sbin/shutdown -h now\n(root) NOPASSWD: /opt/test/shutdown -h now\n",
            "/sbin/shutdown -h now\n",
        ):
            rc_bad = aws_worker.run_batch(
                machine="aws-box",
                lane="micro",
                systems_arg="dolt",
                poweroff=True,
                board=self.board,
                runs_dir=self.runs,
                step_runner=lambda cmd, rem, env: (steps.append(cmd) or (0, False, False)),
                cmd_runner=lambda cmd, out=bad_stdout, **kw: subprocess.CompletedProcess(cmd, 0, out, ""),
                port_checker=lambda _: False,
                sys_platform="Darwin",
            )
            self.assertEqual(rc_bad, 1, bad_stdout)
            self.assertEqual(steps, [])

    def test_negative_signal_and_preflight_deadline_and_validation_crash_poweroff(self) -> None:
        # 1. Negative signal (-9 / -SIGKILL) aborts batch before next system
        seen: list[str] = []
        rc_sigkill = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt matrixone",
            board=self.board,
            runs_dir=self.runs,
            step_runner=lambda cmd, rem, env: (seen.append(cmd[3]) or (-9, aws_worker.is_interrupted_returncode(-9), False)),
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )
        self.assertEqual(rc_sigkill, 130)
        self.assertEqual(seen, ["dolt"])

        # 2. Preflight consuming batch deadline aborts before starting any child step (even when shutdown also fails)
        fake_now = [100.0]
        child_called: list[str] = []

        def slow_preflight_and_failing_shutdown(cmd, **kw):
            if "-l" in cmd:
                return subprocess.CompletedProcess(cmd, 0, "(ALL) NOPASSWD: /sbin/shutdown -h now\n", "")
            if "-h" in cmd:
                return subprocess.CompletedProcess(cmd, 1, "", "shutdown failed")
            return subprocess.CompletedProcess(cmd, 0, "", "")

        def slow_port_checker(scope):
            fake_now[0] += 120.0
            return False

        rc_deadline = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt",
            batch_deadline_min=1.0,
            poweroff=True,
            board=self.board,
            runs_dir=self.runs,
            step_runner=lambda cmd, rem, env: (child_called.append(cmd[3]) or (0, False, False)),
            cmd_runner=slow_preflight_and_failing_shutdown,
            port_checker=slow_port_checker,
            sys_platform="Darwin",
            clock=lambda: fake_now[0],
        )
        self.assertEqual(rc_deadline, 124)
        self.assertEqual(child_called, [])

        # 3. Invalid UTF-8 in produced artifact does not skip poweroff
        shutdown_calls: list[list[str]] = []

        def write_bad_utf8(cmd, rem, env):
            scale = int(cmd[cmd.index("--scale") + 1])
            out = self.board / cmd[3] / "verbs" / "20261020" / f"bb_{scale:08x}.json"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(b"\xff\xfeinvalid utf8")
            return 0, False, False

        def track_shutdown(cmd, **kw):
            if "-l" in cmd:
                return subprocess.CompletedProcess(cmd, 0, "(ALL) NOPASSWD: /sbin/shutdown -h now\n", "")
            if "-h" in cmd:
                shutdown_calls.append(list(cmd))
            return subprocess.CompletedProcess(cmd, 0, "", "")

        rc_utf8 = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt",
            poweroff=True,
            board=self.board,
            runs_dir=self.runs,
            step_runner=write_bad_utf8,
            cmd_runner=track_shutdown,
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )
        self.assertEqual(rc_utf8, 1)
        self.assertEqual(len(shutdown_calls), 1, "poweroff must still run when validation encounters invalid UTF-8")

        # 4. Advancing clock past deadline inside artifact validator returns 124
        val_now = [100.0]
        art = self.board / "dolt" / "verbs" / "20261020" / "bb_00000001.json"
        art.parent.mkdir(parents=True, exist_ok=True)
        art.write_text(json.dumps(self._valid_micro_payload("dolt")))
        with mock.patch("leaderboard.verbs.validate_verbs", side_effect=lambda p, b: (val_now.__setitem__(0, 300.0) or [])):
            self.assertEqual(
                aws_worker.validate_batch_artifacts([art], [], board=self.board, deadline=200.0, clock=lambda: val_now[0]),
                124,
            )

    def test_execute_step_terminates_surviving_descendant_on_timeout(self) -> None:
        pid_file = self.tmp / "grandchild.pid"
        script = (
            "import os, signal, subprocess, sys, time; "
            f"p = subprocess.Popen([sys.executable, '-c', 'import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)']); "
            f"open({str(pid_file)!r}, 'w').write(str(p.pid)); "
            "signal.signal(signal.SIGTERM, lambda *_: sys.exit(0)); "
            "time.sleep(60)"
        )
        rc, interrupted, timed_out = aws_worker.execute_step(
            [__import__("sys").executable, "-c", script],
            remaining_sec=0.3,
            env=dict(__import__("os").environ),
        )
        self.assertEqual((rc, interrupted, timed_out), (124, False, True))
        grandchild_pid = int(pid_file.read_text().strip())
        with self.assertRaises(ProcessLookupError):
            __import__("os").kill(grandchild_pid, 0)

    def test_systemd_conflicts_open_ports_and_batch_scoped_validation(self) -> None:
        # 1. pg18-bench active on Linux is caught by systemd preflight
        with mock.patch("shutil.which", return_value="/bin/systemctl"):
            with self.assertRaisesRegex(RuntimeError, "pg18-bench"):
                aws_worker.check_linux_systemd_conflicts(
                    sys_platform="Linux",
                    run_cmd=lambda cmd, **kw: subprocess.CompletedProcess(
                        cmd, 0 if cmd[-1] == "pg18-bench" else 3, "", ""
                    ),
                )

        # 2. Open benchmark port is caught by verify_host_clean
        with self.assertRaisesRegex(RuntimeError, "already accepting connections"):
            aws_worker.verify_host_clean(
                board=self.board,
                runs_dir=self.runs,
                check_port=lambda scope: int(scope["port"]) == 5433,
            )

        # 3. Unrelated broken historical result on disk does not fail a clean batch
        broken_historical = self.board / "matrixone" / "results" / "20260101" / "old-box.json"
        broken_historical.parent.mkdir(parents=True, exist_ok=True)
        broken_historical.write_text("{broken json")

        def step_ok(cmd, rem, env):
            self._write_valid_micro_payload(cmd)
            return 0, False, False

        rc = aws_worker.run_batch(
            machine="aws-box",
            lane="micro",
            systems_arg="dolt",
            board=self.board,
            runs_dir=self.runs,
            step_runner=step_ok,
            port_checker=lambda _: False,
            sys_platform="Darwin",
        )
        self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
