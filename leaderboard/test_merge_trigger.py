"""Trust-boundary checks for alpha benchmark selection."""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from leaderboard.merge_trigger import select_system


class MergeSelection(unittest.TestCase):
    def setUp(self) -> None:
        self.repo = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.repo)
        self.git("init", "-q")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.systems = self.repo / "leaderboard" / "systems"
        supported = mock.patch("leaderboard.merge_trigger.connector_names", return_value=["local_db", "second_db", "hosted_db"])
        supported.start()
        self.addCleanup(supported.stop)
        for name, hosted in (("local_db", "no"), ("second_db", "no"), ("hosted_db", "yes")):
            directory = self.systems / name
            directory.mkdir(parents=True)
            (directory / "system.json").write_text(json.dumps({"hosted": hosted}))
        self.before = self.commit()

    def git(self, *args: str) -> str:
        return subprocess.run(
            ["git", *args], cwd=self.repo, check=True, capture_output=True, text=True,
        ).stdout.strip()

    def commit(self) -> str:
        self.git("add", ".")
        self.git("commit", "-qm", "Test change")
        return self.git("rev-parse", "HEAD")

    def select_change(self) -> str:
        return select_system(self.repo, before=self.before, after=self.commit())

    def test_selects_system_docs_and_ignores_shared_files(self) -> None:
        (self.systems / "local_db" / "README.md").write_text("Updated instructions\n")
        (self.systems / "_shared").mkdir()
        (self.systems / "_shared" / "helper.py").write_text("pass\n")
        (self.systems / "__init__.py").write_text("")
        self.assertEqual(self.select_change(), "local_db")

    def test_rejects_two_changed_systems(self) -> None:
        for name in ("local_db", "second_db"):
            (self.systems / name / "README.md").write_text("Updated instructions\n")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.select_change()

    def test_rejects_a_deleted_system(self) -> None:
        shutil.rmtree(self.systems / "local_db")
        with self.assertRaisesRegex(ValueError, "no existing runnable"):
            self.select_change()

    def test_rejects_shared_only_changes(self) -> None:
        (self.systems / "__init__.py").write_text("")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            self.select_change()

    def test_manual_selection_checks_metadata_without_importing_connector(self) -> None:
        self.assertEqual(select_system(self.repo, system="local_db"), "local_db")
        with self.assertRaisesRegex(ValueError, "only self-hosted"):
            select_system(self.repo, system="hosted_db")
        with mock.patch("leaderboard.merge_trigger.connector_names", return_value=[]), \
                self.assertRaisesRegex(ValueError, "no existing runnable"):
            select_system(self.repo, system="local_db")

    def test_rejects_unsafe_names_and_invalid_revisions(self) -> None:
        for name in ("../local_db", "local_db\n", "local-db", "", "_shared", "1db", "_db"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                select_system(self.repo, system=name)
        for revision in (None, "main", "-" * 40, "0" * 40):
            with self.subTest(revision=revision), self.assertRaises(ValueError):
                select_system(self.repo, before=revision, after=self.before)
        with self.assertRaisesRegex(ValueError, "not both"):
            select_system(self.repo, system="local_db", after=self.before)

    def test_rejects_non_object_and_missing_hosted_metadata(self) -> None:
        for metadata in ([], {}, {"hosted": False}):
            (self.systems / "local_db" / "system.json").write_text(json.dumps(metadata))
            with self.subTest(metadata=metadata), self.assertRaisesRegex(ValueError, "only self-hosted"):
                select_system(self.repo, system="local_db")


class WorkflowTrigger(unittest.TestCase):
    def test_benchmark_workflow_requires_manual_dispatch(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-benchmark.yml").read_text()
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotIn("pull_request:", workflow)
        self.assertNotIn("\n  push:", workflow)
        self.assertIn("runs-on: [self-hosted, branchbench-controller]", workflow)
        self.assertIn('python -m leaderboard.merge_trigger --system "$SYSTEM"', workflow)
        self.assertIn("aws sts get-caller-identity", workflow)
        self.assertNotIn("AWS_CONFIG_FILE", workflow)
        self.assertNotIn("AWS_SHARED_CREDENTIALS_FILE", workflow)

    def test_alpha_frontend_workflow_only_deploys_the_site(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-frontend.yml").read_text()
        self.assertIn("push:\n    branches: [main]", workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertIn("runs-on: [self-hosted, branchbench-alpha-frontend]", workflow)
        self.assertIn("ref: main", workflow)
        self.assertIn("python -m leaderboard.site --phase alpha", workflow)
        self.assertIn("/var/www/html", workflow)
        for command in ("pull_request:", "leaderboard.run", "aws ", "aws_alpha", "ssh ", "scp ", "rsync ", "s3"):
            self.assertNotIn(command, workflow)


if __name__ == "__main__":
    unittest.main()
