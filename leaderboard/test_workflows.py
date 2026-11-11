"""The two Actions workflows stay within their roles."""

from __future__ import annotations

import unittest
from pathlib import Path


class Workflows(unittest.TestCase):
    def test_alpha_benchmark_follows_engine_main_on_the_controller(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-benchmark.yml").read_text()
        self.assertIn("schedule:", workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotIn("pull_request:", workflow)
        self.assertIn("runs-on: [self-hosted, branchbench-controller]", workflow)
        self.assertIn("git ls-remote https://github.com/branch-bench/BranchBench2.git refs/heads/main", workflow)
        self.assertIn("aws_alpha.sh run", workflow)
        self.assertIn("BENCHMARK_LANE: ${{ steps.pr.outputs.number != '' && 'all' || inputs.lane || 'all' }}", workflow)
        self.assertIn('--preset mini --lane "$BENCHMARK_LANE"', workflow)
        self.assertIn("default: all", workflow)
        for lane in ("micro", "macro", "all"):
            self.assertIn(f"          - {lane}", workflow)
        self.assertIn("if: always() && steps.benchmark.outcome != 'skipped'", workflow)
        self.assertIn("aws_alpha.sh collapse", workflow)
        self.assertNotIn("AWS_CONFIG_FILE", workflow)
        self.assertIn("leaderboard.engine_pr", workflow)
        self.assertIn('--engine-commit "$ENGINE_COMMIT"', workflow)
        self.assertIn("leaderboard/.runs/pr-results/${{ steps.pr.outputs.sha }}", workflow)
        self.assertIn("steps.benchmark.outcome == 'success' && steps.artifacts.outcome == 'success'", workflow)
        self.assertIn("if-no-files-found: error", workflow)
        self.assertNotIn("pull_request_target:", workflow)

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
