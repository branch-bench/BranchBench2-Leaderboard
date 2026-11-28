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
from leaderboard.connector import (
    BOARD,
    Connector,
    connector_names,
    load_connector,
    load_system,
    parse_system,
    system_catalog,
    system_dir,
)
from leaderboard.verbs import VERBS_SUITE
from microbench.verbs.grid import BASE, VERBS, points_for_run

ENGINE = {"name": "db-fork", "version": "0.2.0", "url": "https://github.com/branch-bench/BranchBench2.git", "commit": "2" * 40}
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
            ignore=shutil.ignore_patterns(".runs", ".site", "macro", "verbs", "dataops"),
        )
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

    def _batch(self, step_runner, **selection) -> int:
        return aws_worker.run_batch(
            machine="aws-box", board=self.board, runs_dir=self.runs, step_runner=step_runner,
            port_checker=lambda _: False, sys_platform="Darwin", **{"systems_arg": "dolt", **selection},
        )

    def test_scale_condition_mode_and_deadline_selection_reach_the_runners(self) -> None:
        commands: list[list[str]] = []

        def record_command(cmd, remaining, env):
            commands.append(cmd)
            return 1, False, False  # the fake runner writes no record

        self._batch(record_command, preset="mini", scales_arg="4, 1", verbs_arg="branch,delete", axes_arg="scale,delete:parallel",
                    macro_mode="both", micro_deadline_min=45, macro_deadline_min=20)
        micro = [cmd for cmd in commands if cmd[2] == "leaderboard.verbs"]
        macro = [cmd for cmd in commands if cmd[2] == "leaderboard.run_macro"]
        self.assertEqual([cmd[cmd.index("--scale") + 1] for cmd in micro], ["1", "4"], "the grid order, whatever the order asked")
        for cmd in micro:
            self.assertEqual(cmd[cmd.index("--verbs") + 1], "branch,delete")
            self.assertEqual(cmd[cmd.index("--axes") + 1], "scale,delete:parallel")
            self.assertEqual(cmd[cmd.index("--deadline-min") + 1], "45")
        self.assertEqual(["--native-only" in cmd for cmd in macro], [False, True], "simulation first, then native only")
        for cmd in macro:
            self.assertEqual((cmd[cmd.index("--preset") + 1], cmd[cmd.index("--deadline-min") + 1]), ("mini", "20"))

        commands.clear()
        self._batch(record_command, lane="macro", macro_mode="native-only")
        self.assertEqual([("--native-only" in cmd, "--deadline-min" in cmd) for cmd in commands], [(True, False)])
        commands.clear()
        self._batch(record_command, lane="micro")
        self.assertEqual([cmd[cmd.index("--scale") + 1] for cmd in commands], ["1", "2", "4", "8"])
        self.assertFalse(any(flag in cmd for cmd in commands for flag in ("--verbs", "--axes", "--deadline-min")),
                         "without a selection the runners keep their own defaults")

    def test_an_invalid_selection_stops_the_batch_before_any_step(self) -> None:
        steps: list[list[str]] = []
        runner = lambda cmd, remaining, env: (steps.append(cmd) or (0, False, False))
        for selection in ({"scales_arg": "3"}, {"scales_arg": "1,1"}, {"verbs_arg": "branch,log"}, {"axes_arg": "nope"},
                          {"macro_mode": "fast"}, {"micro_deadline_min": 0}, {"macro_deadline_min": 900, "batch_deadline_min": 300}):
            with self.subTest(selection):
                self.assertEqual(self._batch(runner, **selection), 2)
        self.assertEqual(steps, [])

    def test_an_interrupted_batch_keeps_its_records_and_a_resumed_retry_runs_only_the_rest(self) -> None:
        commit = "0" * 40  # the source commit of the fixture records
        scales_run: list[int] = []

        def interrupted_at_two(cmd, remaining, env):
            scale = int(cmd[cmd.index("--scale") + 1])
            scales_run.append(scale)
            if scale == 2:
                return 130, True, False
            self._write_valid_micro_payload(cmd)
            return 0, False, False

        self.assertEqual(self._batch(interrupted_at_two, lane="micro"), 130)
        self.assertEqual(scales_run, [1, 2], "the interruption stops the batch")
        first = self.board / "dolt" / "verbs" / "20261020" / "bb_00000001.json"
        kept = first.read_bytes()

        def complete(cmd, remaining, env):
            scales_run.append(int(cmd[cmd.index("--scale") + 1]))
            self._write_valid_micro_payload(cmd)
            return 0, False, False

        scales_run.clear()
        with mock.patch.object(aws_worker, "source_commit", return_value=commit):
            self.assertEqual(self._batch(complete, lane="micro", resume=True), 0)
        self.assertEqual(scales_run, [2, 4, 8], "the completed scale is not measured again")
        self.assertEqual(first.read_bytes(), kept, "the completed record survives the retry unchanged")

        # The site rebuild keeps the completed record.
        from leaderboard import site
        data = (site.assemble("local", self.board) / "data.js").read_text()
        self.assertIn('"run_id": "bb_00000001"', data)
        self.assertTrue((self.board / ".site" / "local" / "dolt" / "verbs" / "20261020" / "bb_00000001.json").is_file())

        # A record from other sources or another machine does not stand for this batch.
        for other in ({"source_commit": "f" * 40}, {"machine": "other-box"}):
            with self.subTest(other):
                scales_run.clear()
                with mock.patch.object(aws_worker, "source_commit", return_value=other.get("source_commit", commit)):
                    aws_worker.run_batch(machine=other.get("machine", "aws-box"), lane="micro", systems_arg="dolt", scales_arg="1",
                                         resume=True, board=self.board, runs_dir=self.runs, step_runner=complete,
                                         port_checker=lambda _: False, sys_platform="Darwin")
                self.assertEqual(scales_run, [1])
        # A record with other sampling, another profile or another selection is not this step's record.
        path = self.board / "dolt" / "verbs" / "20261020" / "bb_00000001.json"
        standard = self._valid_micro_payload("dolt", scale=1)
        for name, changed in (("three timed runs", {"reps": 3, "warmup": 1, "stats": {**standard["stats"], "reps": 3, "warmup": 1}}),
                              ("a local profile", {"execution_profile": "local_single_host"})):
            with self.subTest(name):
                path.write_text(json.dumps({**standard, **changed}))
                with mock.patch.object(aws_worker, "source_commit", return_value=commit):
                    self.assertIsNone(aws_worker.completed_micro(self.board, "dolt", "aws-box", 1, [], [], commit))
        path.write_text(json.dumps(standard))
        with mock.patch.object(aws_worker, "source_commit", return_value=commit):
            self.assertEqual(aws_worker.completed_micro(self.board, "dolt", "aws-box", 1, list(reversed(VERBS)), [], commit), path,
                             "the order of the selected operations does not make a new step")
            self.assertIsNone(aws_worker.completed_micro(self.board, "dolt", "aws-box", 1, ["branch"], [], commit))
        # Without --resume a retry measures every step again.
        scales_run.clear()
        self._batch(complete, lane="micro", scales_arg="1,2")
        self.assertEqual(scales_run, [1, 2])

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

        # 3. An unrelated broken historical record does not fail a clean batch.
        broken_historical = self.board / "matrixone" / "verbs" / "20260101" / "bb_00000001.json"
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


class PaperConformance(unittest.TestCase):
    def test_paper_21_axes_match_appendix_and_exclude_delete_live(self) -> None:
        from leaderboard import site, validate_macro, verbs

        expected_pairs = (
            ("branch", "scale"), ("branch", "age"), ("branch", "live"),
            ("commit", "rows"), ("commit", "scale"),
            ("diff", "rows"), ("diff", "scale"),
            ("merge", "rows"), ("merge", "scale"), ("merge", "conflict"),
            ("rebase", "rows"), ("rebase", "commits"), ("rebase", "scale"),
            ("reset", "distance"), ("reset", "scale"),
            ("revert", "rows"), ("revert", "scale"),
            ("delete", "scale"), ("delete", "commits"), ("delete", "written"), ("delete", "parallel"),
        )
        self.assertEqual(verbs.PAPER_AXIS_KEYS, expected_pairs)
        self.assertEqual([(a["verb"], a["name"]) for a in site.verbs_grid()], list(expected_pairs))
        self.assertNotIn(("delete", "live"), verbs.PAPER_AXIS_KEYS)
        self.assertEqual(validate_macro.VERBS, ("branch", "commit", "diff", "merge", "rebase", "revert", "reset", "delete"))

    def test_not_applicable_invariants_do_not_downgrade_completed_passing_runs(self) -> None:
        from leaderboard.test_macro import CHILD, good_evidence, invariants
        from leaderboard.validate_macro import classify

        passing_with_na = good_evidence(
            invariants=invariants(
                checked=2,
                passed=2,
                failed=0,
                not_applicable=1,
                results=[
                    {"name": "S1.1", "passed": True, "detail": ""},
                    {"name": "S1.2", "passed": True, "detail": ""},
                    {"name": "S1.3", "passed": None, "detail": "n/a"},
                ],
            )
        )
        self.assertEqual(classify(passing_with_na, CHILD), ("verified", []))

        failed_with_na = good_evidence(
            invariants=invariants(
                checked=2,
                passed=1,
                failed=1,
                not_applicable=1,
                all_passed=False,
                results=[
                    {"name": "S1.1", "passed": True, "detail": ""},
                    {"name": "S1.2", "passed": False, "detail": "bad"},
                    {"name": "S1.3", "passed": None, "detail": "n/a"},
                ],
            )
        )
        status, reasons = classify(failed_with_na, CHILD)
        self.assertEqual(status, "failed")
        self.assertTrue(any("not applicable" in r for r in reasons), reasons)

        unsupported_with_na = {**passing_with_na, "unsupported_ops": ["MERGE:not implemented"]}
        status, reasons = classify(unsupported_with_na, CHILD)
        self.assertEqual(status, "incomplete")
        self.assertTrue(any("not applicable" in r for r in reasons), reasons)

        all_na = good_evidence(
            invariants=invariants(
                checked=0,
                passed=0,
                failed=0,
                not_applicable=1,
                results=[{"name": "S1.1", "passed": None, "detail": "n/a"}],
            )
        )
        self.assertEqual(classify(all_na, CHILD)[0], "incomplete")

    def test_verbs_storage_scope_recorded_validated_and_exported(self) -> None:
        from leaderboard import verbs

        self.assertEqual(verbs.STORAGE_SCOPES, ("database", "server", "project"))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for declared, expected in (("project", "project"), ("server", "server"), ("database", "database"), ("cluster", None)):
                with self.subTest(declared=declared):
                    outdir = root / f"out-{declared}"
                    suite_type = type("FakeSuite", (), {"STORAGE_SCOPE": declared})
                    fake_target = mock.Mock(suite_type=suite_type)
                    seen_argv: list[str] = []

                    def fake_run_engine(system, database, callback):
                        self.assertEqual((system, database), ("neon", "bb_12345678"))
                        return callback(fake_target, "Neon")

                    def fake_driver_run(engine_argv, *, target, system_name):
                        seen_argv.extend(engine_argv)
                        self.assertIs(target, fake_target)
                        self.assertEqual(system_name, "neon")

                    with (
                        mock.patch.object(verbs, "run_engine", side_effect=fake_run_engine),
                        mock.patch("microbench.verbs.driver.run", side_effect=fake_driver_run),
                    ):
                        rc = verbs.run_child([
                            "--system", "neon",
                            "--database", "bb_12345678",
                            "--outdir", str(outdir),
                            "--scale", "1",
                        ])
                    self.assertEqual(rc, 0)
                    self.assertEqual(json.loads((outdir / verbs.LANE_FILE).read_text()), {"storage_scope": expected})
                    self.assertEqual(seen_argv, ["--outdir", str(outdir), "--scale", "1"])

            board = root / "board"
            expected_pts = [pt.id for pt in points_for_run(1)]

            def make_record(run_id: str, machine: str, **extra) -> dict:
                return {
                    "suite": VERBS_SUITE,
                    "run_id": run_id,
                    "system": load_system("dolt")["system"],
                    "scale": 1,
                    "base": dict(BASE),
                    "verbs": list(VERBS),
                    "axes": None,
                    "reps": 10,
                    "warmup": 3,
                    "expected_points": expected_pts,
                    "date": "2026-10-20",
                    "started": "2026-10-20T12:00:00+00:00",
                    "machine": machine,
                    "version": "1.0.0",
                    "execution_profile": "local_single_host",
                    "native_only": False,
                    "exit_code": 0,
                    "timed_out": False,
                    "outcome": {"status": "verified", "reasons": []},
                    "cleanup": {"status": "verified", "detail": "clean"},
                    "server": {"started_here": True, "stop": "stopped"},
                    "stats": {
                        "status": "completed",
                        "scale": 1,
                        "reps": 10,
                        "warmup": 3,
                        "native_only": False,
                        "points": [
                            {"id": pid, "verb": pid.split(":", 1)[0], "status": "unsupported", "failed": 0}
                            for pid in expected_pts
                        ],
                    },
                    "source": {"commit": "0" * 40, "dirty": False, "changed_during_run": False, "source_sha256": "1" * 64},
                    "python": "3.13.14",
                    "lock_sha256": "0" * 64,
                    "engine": ENGINE,
                    "environment": {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30},
                    **extra,
                }

            day_dir = board / "dolt" / "verbs" / "20261020"
            day_dir.mkdir(parents=True)
            legacy_file = day_dir / "bb_00000001.json"
            legacy_file.write_text(json.dumps(make_record("bb_00000001", "box-legacy")))
            self.assertEqual(verbs.validate_verbs(legacy_file, board), [])

            for idx, scope in enumerate(("project", "server", "database"), start=2):
                scoped = day_dir / f"bb_0000000{idx}.json"
                scoped.write_text(json.dumps(make_record(f"bb_0000000{idx}", f"box-{scope}", storage_scope=scope)))
                self.assertEqual(verbs.validate_verbs(scoped, board), [], scope)

            invalid = day_dir / "bb_00000009.json"
            invalid.write_text(json.dumps(make_record("bb_00000009", "box-invalid", storage_scope="cluster")))
            self.assertTrue(any("storage_scope" in p for p in verbs.validate_verbs(invalid, board)))

            entries, excluded = verbs.build_verbs(board)
            by_run = {entry["run_id"]: entry for entry in entries}
            self.assertIsNone(by_run["bb_00000001"]["storage_scope"])
            self.assertEqual(by_run["bb_00000002"]["storage_scope"], "project")
            self.assertEqual(by_run["bb_00000003"]["storage_scope"], "server")
            self.assertEqual(by_run["bb_00000004"]["storage_scope"], "database")
            self.assertEqual(by_run["bb_00000001"]["tags"], load_system("dolt")["tags"])
            self.assertEqual([item["source"] for item in excluded], ["dolt/verbs/20261020/bb_00000009.json"])

    def test_validate_macro_workflow_supported_native_only_copy_and_presets(self) -> None:
        from leaderboard import validate_macro
        from leaderboard.test_macro import CHILD, good_evidence

        self.assertEqual(validate_macro.PRESETS, {"mini": "Quick (mini)", "full": "Full"})

        status, reasons = validate_macro.classify(good_evidence(workflow_supported=False, unsupported_ops=[]), CHILD)
        self.assertEqual(status, "incomplete")
        self.assertIn("workflow marked unsupported", reasons)

        bad_ws_status, _ = validate_macro.classify(good_evidence(workflow_supported="false"), CHILD)
        self.assertEqual(bad_ws_status, "unverified")

        native_status, native_reasons = validate_macro.classify(good_evidence(native_only=True), CHILD)
        self.assertEqual(native_status, "incomplete")
        self.assertIn("Native only mode: simulated operations are off", native_reasons)

    def test_verbs_measured_point_failures_raw_reconciliation_and_tags(self) -> None:
        from leaderboard import verbs

        expected_pts = [pt.id for pt in points_for_run(1, ["branch", "delete"], None)]

        def ok_point(pid: str, *, latency_p50: float = 0.01, rep_lat: float = 0.01,
                     storage_p50: float | None = 1024.0, rep_storage: float | None = 1024.0,
                     storage_key: str = "storage_delta", timed: bool = True, rep_status: str | None = "OK") -> dict:
            reps = []
            for _ in range(10):
                rep: dict = {"timed": timed, "status": rep_status, "latency": rep_lat}
                if rep_storage is not None:
                    rep[storage_key] = rep_storage
                reps.append(rep)
            pt: dict = {
                "id": pid,
                "verb": pid.split(":", 1)[0],
                "status": "ok",
                "failed": 0,
                "latency": {"n": 10, "min": latency_p50, "p10": latency_p50, "p50": latency_p50, "p90": latency_p50, "max": latency_p50},
                "reps": reps,
            }
            if storage_p50 is not None:
                pt["storage"] = {"n": 10, "min": storage_p50, "p10": storage_p50, "p50": storage_p50, "p90": storage_p50, "max": storage_p50}
            return pt

        def make_record(points: list[dict], *, setup_storage: int | None = 4096, run_id: str = "bb_12345678") -> dict:
            stats: dict = {
                "status": "completed",
                "scale": 1,
                "reps": 10,
                "warmup": 3,
                "native_only": False,
                "points": points,
            }
            if setup_storage is not None:
                stats["setup"] = {"storage_bytes": setup_storage}
            return {
                "suite": VERBS_SUITE,
                "run_id": run_id,
                "system": load_system("dolt")["system"],
                "scale": 1,
                "base": dict(BASE),
                "verbs": ["branch", "delete"],
                "axes": None,
                "reps": 10,
                "warmup": 3,
                "expected_points": expected_pts,
                "date": "2026-10-20",
                "started": "2026-10-20T12:00:00+00:00",
                "machine": "box",
                "version": "1.0.0",
                "execution_profile": "local_single_host",
                "native_only": False,
                "exit_code": 0,
                "timed_out": False,
                "outcome": {"status": "verified", "reasons": []},
                "cleanup": {"status": "verified", "detail": "clean"},
                "server": {"started_here": True, "stop": "stopped"},
                "stats": stats,
                "source": {"commit": "0" * 40, "dirty": False, "changed_during_run": False, "source_sha256": "1" * 64},
                "python": "3.13.14",
                "lock_sha256": "0" * 64,
                "engine": ENGINE,
                "environment": {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30},
            }

        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp)
            day = board / "dolt" / "verbs" / "20261020"
            day.mkdir(parents=True)

            # Measured failed, crashed, timed_out, and negative disk_delta_bytes points survive alongside ok neighbors.
            mixed_pts = [ok_point(pid, storage_p50=-512.0, rep_storage=-512.0, storage_key="disk_delta_bytes") for pid in expected_pts]
            mixed_pts[0] = {"id": expected_pts[0], "verb": "branch", "status": "failed", "failed": 10, "errors": ["lock timeout"], "latency": {}}
            mixed_pts[1] = {"id": expected_pts[1], "verb": "branch", "status": "crashed", "failed": 0, "errors": ["RuntimeError: crash"], "latency": {}}
            mixed_pts[2] = {
                "id": expected_pts[2], "verb": "branch", "status": "timed_out", "failed": 1, "errors": ["deadline"],
                "latency": {"n": 1, "min": 0.2, "p10": 0.2, "p50": 0.2, "p90": 0.2, "max": 0.2},
            }
            mixed_file = day / "bb_12345678.json"
            mixed_file.write_text(json.dumps(make_record(mixed_pts)))
            self.assertEqual(verbs.validate_verbs(mixed_file, board), [])
            entries, excluded = verbs.build_verbs(board)
            self.assertEqual((len(entries), excluded), (1, []))
            self.assertEqual(entries[0]["tags"], load_system("dolt")["tags"])
            by_pid = {pt["id"]: pt for pt in entries[0]["points"]}
            self.assertEqual(by_pid[expected_pts[0]]["status"], "failed")
            self.assertEqual(by_pid[expected_pts[1]]["status"], "crashed")
            self.assertEqual(by_pid[expected_pts[2]]["status"], "timed_out")
            self.assertEqual(by_pid[expected_pts[3]]["status"], "ok")

            # M3 and H6 negative checks: untimed rep, non-OK rep, latency/storage mismatch, missing setup_storage_bytes,
            # unknown status, ok with failed>0, malformed failed point errors/latency.
            bad_cases = {
                "untimed rep": make_record([ok_point(expected_pts[0], timed=False), *(ok_point(p) for p in expected_pts[1:])]),
                "non-OK rep": make_record([ok_point(expected_pts[0], rep_status="FAILED"), *(ok_point(p) for p in expected_pts[1:])]),
                "null rep status": make_record([ok_point(expected_pts[0], rep_status=None), *(ok_point(p) for p in expected_pts[1:])]),
                "latency p50 mismatch": make_record([ok_point(expected_pts[0], latency_p50=0.01, rep_lat=0.5), *(ok_point(p) for p in expected_pts[1:])]),
                "missing setup storage": make_record([ok_point(p) for p in expected_pts], setup_storage=None),
                "storage p50 mismatch": make_record([ok_point(expected_pts[0], storage_p50=1024.0, rep_storage=8192.0), *(ok_point(p) for p in expected_pts[1:])]),
                "storage without rep deltas": make_record([ok_point(expected_pts[0], storage_p50=1024.0, rep_storage=None), *(ok_point(p) for p in expected_pts[1:])]),
                "unknown point status": make_record([{"id": expected_pts[0], "verb": "branch", "status": "bogus", "failed": 0}, *(ok_point(p) for p in expected_pts[1:])]),
                "ok with failed reps": make_record([{**ok_point(expected_pts[0]), "failed": 1}, *(ok_point(p) for p in expected_pts[1:])]),
                "failed point bool failed": make_record([{"id": expected_pts[0], "verb": "branch", "status": "failed", "failed": True}, *(ok_point(p) for p in expected_pts[1:])]),
                "failed point bad errors": make_record([{"id": expected_pts[0], "verb": "branch", "status": "crashed", "failed": 0, "errors": [123]}, *(ok_point(p) for p in expected_pts[1:])]),
                "failed point negative latency": make_record([{"id": expected_pts[0], "verb": "branch", "status": "timed_out", "failed": 1, "latency": {"p50": -0.1}}, *(ok_point(p) for p in expected_pts[1:])]),
            }
            for name, payload in bad_cases.items():
                with self.subTest(name):
                    bad_file = day / "bb_deadbeef.json"
                    payload["run_id"] = "bb_deadbeef"
                    bad_file.write_text(json.dumps(payload))
                    self.assertTrue(verbs.validate_verbs(bad_file, board), name)


if __name__ == "__main__":
    unittest.main()
