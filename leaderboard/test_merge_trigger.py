"""Trust-boundary checks for manual alpha benchmark selection."""

from __future__ import annotations

import unittest
from pathlib import Path

from leaderboard.merge_trigger import select_system


class MergeSelection(unittest.TestCase):
    def test_selects_self_hosted_system(self) -> None:
        self.assertEqual(select_system("dolt_mysql"), "dolt_mysql")

    def test_rejects_hosted_unknown_and_unsafe_systems(self) -> None:
        with self.assertRaisesRegex(ValueError, "only self-hosted"):
            select_system("neon")
        with self.assertRaisesRegex(ValueError, "no existing runnable"):
            select_system("no_such_system")
        for name in ("bauplan", "terminusdb"):
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "no existing runnable"):
                select_system(name)
        for name in ("../dolt", "dolt\n", "dolt-mysql", "", "_db", "1db"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                select_system(name)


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
