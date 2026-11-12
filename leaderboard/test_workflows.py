"""The two Actions workflows stay within their roles."""

from __future__ import annotations

import shlex
import subprocess
import tempfile
import textwrap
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

    def test_alpha_frontend_cleanup_removes_only_retired_scripts_after_copy(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-frontend.yml").read_text()
        deployment = workflow.split("- name: Deploy frontend code to nginx", 1)[1].split("run: |\n", 1)[1]
        commands = textwrap.dedent(deployment.split("          chmod 755", 1)[0])
        self.assertLess(commands.index("cp -a "), commands.index("rm -f -- "))
        retired = ("vendor", "controls", "dom", "details", "scenes", "micro", "macro", "hardware", "matrix", "insights", "analysis", "app")
        runtime = ("data.js", "macro-data.js", "dolt/results/20261111/box.json", "dolt/macro/20261111/bb_00000001.json", "dolt/verbs/20261111/bb_00000002.json")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            staged, target = root / "staged site", root / "published site"
            for relative in ("js/leaderboard.js", "js/wizard.js", *runtime):
                path = staged / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(f"new {relative}")
            preserved = {relative: f"existing {relative}" for relative in (*runtime, "js/unrelated.js", "js/nested/app.js", "custom.css")}
            for relative, content in preserved.items():
                path = target / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content)
            for name in retired:
                (target / "js" / f"{name}.js").write_text("retired")
            script = commands.replace("leaderboard/.site/alpha", shlex.quote(str(staged))).replace("/var/www/html", shlex.quote(str(target)))
            result = subprocess.run(["bash", "-e", "-c", script], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            for name in retired:
                self.assertFalse((target / "js" / f"{name}.js").exists(), name)
            for relative, content in preserved.items():
                self.assertEqual((target / relative).read_text(), content, relative)
            for relative in ("js/leaderboard.js", "js/wizard.js"):
                self.assertEqual((target / relative).read_text(), f"new {relative}")

            failed_target = root / "failed copy"
            (failed_target / "js").mkdir(parents=True)
            for name in retired:
                (failed_target / "js" / f"{name}.js").write_text("keep until replacement succeeds")
            failed_script = commands.replace("leaderboard/.site/alpha", shlex.quote(str(root / "missing staged site"))).replace("/var/www/html", shlex.quote(str(failed_target)))
            failed = subprocess.run(["bash", "-e", "-c", failed_script], capture_output=True, text=True)
            self.assertNotEqual(failed.returncode, 0)
            for name in retired:
                self.assertEqual((failed_target / "js" / f"{name}.js").read_text(), "keep until replacement succeeds")



if __name__ == "__main__":
    unittest.main()
