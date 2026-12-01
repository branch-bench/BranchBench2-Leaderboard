"""Servers started through the engine's lifecycle module (the container a system's
server block names; scripts too on engines that still had them), with a fallback
to scripts for an engine pinned before that module existed."""

import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from leaderboard import aws_worker
from leaderboard import connector as board_connector
from leaderboard import runtime as runner

SELF_HOSTED = {"system": "X", "hosted": "no", "credentials": []}
HOSTED = {"system": "H", "hosted": "yes", "credentials": ["H_KEY"]}


class Lifecycle(unittest.TestCase):
    def test_the_engine_runs_each_step_for_a_self_hosted_system(self):
        engine = mock.Mock()
        engine.run_step.return_value = True
        with mock.patch.object(runner, "_engine_lifecycle", return_value=engine), \
                mock.patch.object(runner, "load_system", return_value=SELF_HOSTED):
            self.assertTrue(runner.lifecycle(Path("/x/systems/newdb"), "check", {"A": "1"}))
        engine.run_step.assert_called_once_with("newdb", "check", {"A": "1"},
                                                timeout=runner.SCRIPT_TIMEOUT, quiet=True)

    def test_stop_gets_the_stop_timeout_and_is_not_quiet(self):
        engine = mock.Mock()
        with mock.patch.object(runner, "_engine_lifecycle", return_value=engine), \
                mock.patch.object(runner, "load_system", return_value=SELF_HOSTED):
            runner.lifecycle(Path("/x/systems/newdb"), "stop", {})
        self.assertEqual(engine.run_step.call_args.kwargs, {"timeout": runner.STOP_TIMEOUT, "quiet": False})

    def test_a_hosted_system_has_no_server_to_run(self):
        engine = mock.Mock()
        with mock.patch.object(runner, "_engine_lifecycle", return_value=engine), \
                mock.patch.object(runner, "load_system", return_value=HOSTED):
            self.assertTrue(runner.lifecycle(Path("/x/systems/hosted"), "start", {}))
        engine.run_step.assert_not_called()

    def test_an_older_engine_runs_the_scripts(self):
        with tempfile.TemporaryDirectory() as folder, \
                mock.patch.object(runner, "_engine_lifecycle", return_value=None), \
                mock.patch.object(subprocess, "run") as run:
            sysdir = Path(folder)
            (sysdir / "start").write_text("exit 0\n")
            run.return_value.returncode = 0
            self.assertTrue(runner.lifecycle(sysdir, "start", {"A": "1"}))
            self.assertEqual(run.call_args.args[0], ["bash", str(sysdir / "start")])
            self.assertTrue(runner.lifecycle(sysdir, "install", {}))     # absent: nothing to do
            self.assertEqual(run.call_count, 1)


class Runnable(unittest.TestCase):
    def catalog(self, kinds):
        catalog = {"scripted": SELF_HOSTED, "boxed": SELF_HOSTED, "manual": SELF_HOSTED, "hosted": HOSTED}
        lifecycle_kind = lambda name, meta: kinds.get(name)  # noqa: E731
        return (mock.patch.object(board_connector, "engine_system_catalog", return_value=catalog),
                mock.patch.object(board_connector, "engine_connector_names", return_value=list(catalog)),
                mock.patch("dblib.systems.lifecycle_kind", lifecycle_kind, create=True))

    def test_a_self_hosted_system_without_a_managed_server_is_not_runnable(self):
        patches = self.catalog({"scripted": "scripts", "boxed": "server"})
        with patches[0], patches[1], patches[2]:
            self.assertEqual(set(board_connector.system_catalog(runnable=True)), {"scripted", "boxed", "hosted"})
            self.assertIn("manual", board_connector.system_catalog())   # still published


class DataMount(unittest.TestCase):
    def test_a_server_block_gets_its_data_directory_on_the_mount(self):
        catalog = {"newdb": {**SELF_HOSTED, "server": {"image": "x:1", "port": 1,
                                                       "data": {"path": "/data", "env": "NEWDB_DATA_DIR"}}},
                   "dolt_mysql": {**SELF_HOSTED, "server": {"image": "x:1", "port": 1,
                                                            "data": {"path": "/d", "env": "DOLT_MYSQL_DATA_DIR"}}}}
        with tempfile.TemporaryDirectory() as folder, \
                mock.patch.object(aws_worker, "system_catalog", return_value=catalog):
            env = {}
            aws_worker.configure_data_mount(folder, env)
            mount = Path(folder).resolve()
            self.assertEqual(env["NEWDB_DATA_DIR"], str(mount / "newdb" / "data"))
            # the fixed directories of the scripted systems stay as they were
            self.assertEqual(env["DOLT_MYSQL_DATA_DIR"], str(mount / "dolt" / "databases"))
            env = {"NEWDB_DATA_DIR": "/elsewhere"}
            aws_worker.configure_data_mount(folder, env)
            self.assertEqual(env["NEWDB_DATA_DIR"], "/elsewhere")      # an explicit setting wins

    def test_a_server_block_that_names_no_variable_is_left_to_the_connector(self):
        """A newer engine mounts the connector's data directory and has no data.env."""
        catalog = {"newdb": {**SELF_HOSTED, "server": {"image": "x:1", "data": {"path": "/data"}}},
                   "nodata": {**SELF_HOSTED, "server": {"image": "x:1"}}}
        with tempfile.TemporaryDirectory() as folder, \
                mock.patch.object(aws_worker, "system_catalog", return_value=catalog):
            env = {}
            aws_worker.configure_data_mount(folder, env)
            self.assertEqual(env["DOLT_DATA_DIR"], str(Path(folder).resolve() / "doltgres" / "databases"))
            self.assertFalse(any("NEWDB" in key for key in env))


if __name__ == "__main__":
    unittest.main()


class EngineDistribution(unittest.TestCase):
    def test_the_distribution_that_provides_the_imported_engine_is_recorded(self):
        import importlib.metadata
        import dblib
        from leaderboard import runtime
        package = Path(dblib.__file__).resolve().parent
        old, new = mock.Mock(), mock.Mock()
        old.locate_file.return_value = "/elsewhere/site-packages/dblib/__init__.py"
        new.locate_file.return_value = str(package / "__init__.py")
        with mock.patch.object(importlib.metadata, "packages_distributions",
                               return_value={"dblib": ["db-fork", "branchbench"]}), \
                mock.patch.object(importlib.metadata, "distribution",
                                  side_effect=lambda name: {"db-fork": old, "branchbench": new}[name]):
            self.assertIs(runtime.engine_distribution(), new)
        with mock.patch.object(importlib.metadata, "packages_distributions", return_value={"dblib": ["other"]}):
            with self.assertRaises(runtime.RunError):
                runtime.engine_distribution()
