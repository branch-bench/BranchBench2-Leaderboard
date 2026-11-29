"""The two Actions workflows stay within their roles."""

from __future__ import annotations

import os
import shlex
import subprocess
import tempfile
import textwrap
import tomllib
import unittest
from pathlib import Path


class Workflows(unittest.TestCase):
    def test_engine_submodule_matches_the_installed_package_pin(self) -> None:
        root = Path(__file__).resolve().parents[1]
        revision = subprocess.check_output(["git", "rev-parse", ":engine"], cwd=root, text=True).strip()
        url = subprocess.check_output(
            ["git", "config", "--file", ".gitmodules", "--get", "submodule.engine.url"], cwd=root, text=True,
        ).strip()
        project = tomllib.loads((root / "pyproject.toml").read_text())
        self.assertIn(f"db-fork @ git+{url}@{revision}", project["project"]["dependencies"])
        lock = tomllib.loads((root / "uv.lock").read_text())
        engine = next(package for package in lock["package"] if package["name"] == "db-fork")
        self.assertEqual(engine["source"]["git"], f"{url}?rev={revision}#{revision}")

    def test_alpha_benchmark_follows_engine_main_on_the_controller(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-benchmark.yml").read_text()
        self.assertIn("schedule:", workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotIn("pull_request:", workflow)
        self.assertIn("runs-on: [self-hosted, branchbench-controller]", workflow)
        self.assertIn("git submodule update --remote engine", workflow)
        self.assertIn("aws_alpha.sh run", workflow)
        self.assertIn("BENCHMARK_LANE: ${{ steps.pr.outputs.number != '' && 'all' || inputs.lane || 'all' }}", workflow)
        self.assertIn('--preset "$BENCHMARK_PRESET" --lane "$BENCHMARK_LANE"', workflow)
        self.assertIn("BENCHMARK_PRESET: ${{ steps.pr.outputs.number == '' && inputs.preset || 'mini' }}", workflow)
        self.assertIn("default: all", workflow)
        for lane in ("micro", "macro", "all"):
            self.assertIn(f"          - {lane}", workflow)
        self.assertIn("if: always() && steps.benchmark.outcome != 'skipped'", workflow)
        self.assertIn("aws_alpha.sh collapse", workflow)
        self.assertNotIn("AWS_CONFIG_FILE", workflow)
        self.assertIn("leaderboard.engine_pr", workflow)
        self.assertIn('--engine-commit "$ENGINE_COMMIT"', workflow)
        self.assertIn("timeout-minutes: 720", workflow)
        self.assertIn('--batch-deadline-min "$BENCHMARK_BATCH_DEADLINE"', workflow)
        self.assertIn("BENCHMARK_BATCH_DEADLINE: ${{ steps.pr.outputs.number == '' && inputs.batch_deadline_min || '300' }}", workflow)
        self.assertIn("leaderboard/.runs/pr-results/${{ steps.pr.outputs.sha }}", workflow)
        self.assertIn("steps.benchmark.outcome == 'success' && steps.artifacts.outcome == 'success'", workflow)
        self.assertIn("if-no-files-found: error", workflow)
        self.assertNotIn("pull_request_target:", workflow)

    def test_a_manual_alpha_run_selects_scale_condition_mode_and_deadline(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-benchmark.yml").read_text()
        inputs = workflow.split("    inputs:\n", 1)[1].split("\npermissions:", 1)[0]
        for name in (
            "preset",
            "instance_type",
            "max_parallel",
            "root_gb",
            "data_gb",
            "ami_id",
            "batch_deadline_min",
            "scales",
            "verbs",
            "axes",
            "macro_mode",
            "micro_deadline_min",
            "macro_deadline_min",
            "resume",
        ):
            self.assertIn(f"      {name}:\n", inputs)
        for mode in ("simulation", "native-only", "both"):
            self.assertIn(f"          - {mode}", inputs)
        for preset in ("mini", "full"):
            self.assertIn(f"          - {preset}", inputs)
        step = workflow.split("        id: benchmark\n", 1)[1].split("      - name:", 1)[0]
        for flag, variable in (("--instance-type", "BENCHMARK_INSTANCE_TYPE"),
                               ("--max-parallel", "BENCHMARK_MAX_PARALLEL"),
                               ("--root-gb", "BENCHMARK_ROOT_GB"),
                               ("--data-gb", "BENCHMARK_DATA_GB"),
                               ("--ami-id", "BENCHMARK_AMI_ID"),
                               ("--scales", "BENCHMARK_SCALES"), ("--verbs", "BENCHMARK_VERBS"), ("--axes", "BENCHMARK_AXES"),
                               ("--micro-deadline-min", "BENCHMARK_MICRO_DEADLINE"),
                               ("--macro-deadline-min", "BENCHMARK_MACRO_DEADLINE")):
            self.assertIn(f'[ -z "${variable}" ] || selection+=({flag} "${variable}")', step)
            self.assertIn(f"{variable}: ${{{{ steps.pr.outputs.number == '' && inputs.", step,
                          "an engine PR run and a scheduled run keep the defaults")
        self.assertIn('selection=(--macro-mode "$BENCHMARK_MACRO_MODE")', step)
        self.assertIn('[ "$BENCHMARK_RESUME" != true ] || selection+=(--resume)', step)
        self.assertIn('--machine "$BENCHMARK_MACHINE" "${selection[@]}"', step)
        self.assertNotIn("${{ inputs.", step.split("        run: |", 1)[1], "inputs reach the shell only through the environment")

    def test_alpha_benchmark_runs_an_engine_pr_only_on_a_maintainer_request(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-benchmark.yml").read_text()
        step = workflow.split("        id: pr\n", 1)[1].split("      - name:", 1)[0]
        self.assertTrue(step.startswith("        if: inputs.engine_pr != ''\n"),
                        "a scheduled poll never runs unreviewed PR code")
        self.assertIn('engine_pr select --output "$GITHUB_OUTPUT" --pr "$ENGINE_PR"', step)

    def test_workflows_take_credentials_from_actions_secrets_only(self) -> None:
        directory = Path(__file__).parents[1] / ".github" / "workflows"
        for path in sorted(directory.glob("*.yml")):
            text = path.read_text().lower()
            for word in ("bitwarden", "bw-", "bwsecret", "dots-bin", "keychain"):
                self.assertNotIn(word, text, f"{path.name} depends on one maintainer's secret store")
        benchmark = (directory / "alpha-benchmark.yml").read_text()
        self.assertEqual(benchmark.count("ENGINE_GITHUB_TOKEN: ${{ secrets.ENGINE_GITHUB_TOKEN }}"), 2,
                         "the steps that select a PR and report its status")

    def test_alpha_benchmark_publishes_data_through_the_frontend_runner(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-benchmark.yml").read_text()
        handoff, publish = workflow.split("\n  publish:\n", 1)
        self.assertIn("if: always() && steps.benchmark.outcome != 'skipped' && steps.pr.outputs.sha == ''", handoff,
                      "engine PR measurements never reach the alpha site")
        self.assertIn("data: ${{ steps.data.outcome }}", handoff)
        self.assertIn("needs: alpha", publish)
        self.assertIn("if: always() && needs.alpha.outputs.data == 'success'", publish)
        self.assertIn("runs-on: [self-hosted, branchbench-alpha-frontend]", publish)
        self.assertIn("actions/download-artifact@", publish)
        for command in ("ssh ", "rsync ", "aws ", "aws_alpha", "checkout"):
            self.assertNotIn(command, publish)
        commands = textwrap.dedent(publish.split("run: |\n", 1)[1].split("          curl ", 1)[0])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data, target = root / "alpha data", root / "published site"
            generated = ("data.js", "macro-data.js", "dolt/verbs/20261111/bb_00000001.json", "dolt/macro/20261111/campaign_00000001.json")
            for relative in generated:
                path = data / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(f"new {relative}")
            kept = {relative: f"existing {relative}" for relative in ("index.html", "js/leaderboard.js", "dolt/verbs/20261101/bb_00000001.json")}
            for relative, content in {**kept, "data.js": "old data"}.items():
                path = target / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content)
            script = commands.replace("/var/www/html", shlex.quote(str(target)))
            environment = {**os.environ, "ALPHA_DATA": str(data)}
            result = subprocess.run(["bash", "-e", "-c", script], capture_output=True, text=True, env=environment)
            self.assertEqual(result.returncode, 0, result.stderr)
            for relative in generated:
                self.assertEqual((target / relative).read_text(), f"new {relative}")
            for relative, content in kept.items():
                self.assertEqual((target / relative).read_text(), content, relative)

            (data / "data.js").unlink()
            (target / "data.js").write_text("published data")
            refused = subprocess.run(["bash", "-e", "-c", script], capture_output=True, text=True, env=environment)
            self.assertNotEqual(refused.returncode, 0, "an artifact without data.js is not the site data")
            self.assertEqual((target / "data.js").read_text(), "published data")

    def test_alpha_frontend_workflow_only_deploys_the_site(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-frontend.yml").read_text()
        self.assertIn("push:\n    branches: [main]", workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertIn("runs-on: [self-hosted, branchbench-alpha-frontend]", workflow)
        self.assertIn("ref: main", workflow)
        self.assertIn("python -m leaderboard.site --phase alpha", workflow)
        self.assertIn("/var/www/html", workflow)
        for command in (
            "pull_request:",
            "leaderboard.verbs",
            "leaderboard.run_macro",
            "aws ",
            "aws_alpha",
            "ssh ",
            "scp ",
            "rsync ",
            "s3",
        ):
            self.assertNotIn(command, workflow)

    def test_alpha_frontend_cleanup_removes_only_retired_files_after_copy(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "alpha-frontend.yml").read_text()
        deployment = workflow.split("- name: Deploy frontend code to nginx", 1)[1].split("run: |\n", 1)[1]
        commands = textwrap.dedent(deployment.split("          chmod 755", 1)[0])
        self.assertLess(commands.index("cp -a "), commands.index("rm -f -- "))
        self.assertLess(commands.index("cp -a "), commands.index("rm -rf -- "))
        self.assertIn("-type d -name results -prune -exec rm -rf -- {} +", commands)
        scripts = ("vendor", "controls", "dom", "details", "scenes", "micro", "macro", "hardware", "matrix", "analysis", "app")
        retired = (*(f"js/{name}.js" for name in scripts), "vendor.css", "architecture.html", "workflow-diagrams/rl_env.png",
                   "fonts/roboto-latin-variable.woff2", "fonts/Roboto-OFL.txt")
        runtime = ("data.js", "macro-data.js", "dolt/macro/20261111/bb_00000001.json", "dolt/verbs/20261111/bb_00000002.json")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            staged, target = root / "staged site", root / "published site"
            for relative in ("js/leaderboard.js", "js/wizard.js", *runtime):
                path = staged / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(f"new {relative}")
            preserved = {relative: f"existing {relative}" for relative in (*runtime, "js/unrelated.js", "js/nested/app.js", "custom.css", "fonts/custom.woff2")}
            for relative, content in preserved.items():
                path = target / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(content)
            for relative in retired:
                path = target / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("retired")
            legacy = target / "dolt" / "results" / "20261027" / "legacy.json"
            legacy.parent.mkdir(parents=True)
            legacy.write_text("legacy")
            script = commands.replace("leaderboard/.site/alpha", shlex.quote(str(staged))).replace("/var/www/html", shlex.quote(str(target)))
            result = subprocess.run(["bash", "-e", "-c", script], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            for relative in retired:
                self.assertFalse((target / relative).exists(), relative)
            self.assertFalse(legacy.exists(), "the deployed host must not retain legacy connector records")
            for relative, content in preserved.items():
                self.assertEqual((target / relative).read_text(), content, relative)
            for relative in ("js/leaderboard.js", "js/wizard.js"):
                self.assertEqual((target / relative).read_text(), f"new {relative}")

            failed_target = root / "failed copy"
            for relative in retired:
                path = failed_target / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("keep until replacement succeeds")
            failed_script = commands.replace("leaderboard/.site/alpha", shlex.quote(str(root / "missing staged site"))).replace("/var/www/html", shlex.quote(str(failed_target)))
            failed = subprocess.run(["bash", "-e", "-c", failed_script], capture_output=True, text=True)
            self.assertNotEqual(failed.returncode, 0)
            for relative in retired:
                self.assertEqual((failed_target / relative).read_text(), "keep until replacement succeeds")



if __name__ == "__main__":
    unittest.main()
