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

    def test_benchmark_follows_engine_main_on_the_controller(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "benchmark.yml").read_text()
        self.assertIn("schedule:", workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotIn("pull_request:", workflow)
        self.assertIn("runs-on: [self-hosted, branchbench-controller]", workflow)
        self.assertIn("git submodule update --remote engine", workflow)
        self.assertIn("aws_alpha.sh run", workflow)
        self.assertIn("BENCHMARK_TIER: ${{ github.event_name == 'workflow_dispatch' && inputs.tier || vars.BENCHMARK_TIER || 'alpha' }}", workflow)
        self.assertIn("BENCHMARK_LANE: ${{ steps.pr.outputs.number != '' && 'all' || inputs.lane || 'all' }}", workflow)
        self.assertIn('--preset "$preset" --lane "$BENCHMARK_LANE" --batch-deadline-min "$batch_deadline"', workflow)
        self.assertIn("BENCHMARK_PRESET: ${{ steps.pr.outputs.number == '' && inputs.preset || 'auto' }}", workflow)
        self.assertIn("default: all", workflow)
        for lane in ("micro", "macro", "all"):
            self.assertIn(f"          - {lane}", workflow)
        self.assertIn("if: always() && steps.benchmark.outcome != 'skipped'", workflow)
        self.assertIn("aws_alpha.sh collapse", workflow)
        self.assertNotIn("AWS_CONFIG_FILE", workflow)
        self.assertIn("leaderboard.engine_pr", workflow)
        self.assertIn('--engine-commit "$ENGINE_COMMIT"', workflow)
        self.assertIn("timeout-minutes: 720", workflow)
        self.assertIn("leaderboard/.runs/pr-results/${{ steps.pr.outputs.sha }}", workflow)
        self.assertIn("steps.benchmark.outcome == 'success' && steps.artifacts.outcome == 'success'", workflow)
        self.assertIn("if-no-files-found: error", workflow)
        self.assertIn('[ -n "$ENGINE_COMMIT" ] || rm -rf leaderboard/.site/alpha', workflow)
        self.assertIn('grep -Eq \'"hosted"[[:space:]]*:[[:space:]]*"no"\'', workflow)
        self.assertNotIn("pull_request_target:", workflow)

    def test_a_manual_benchmark_run_selects_tier_scale_condition_mode_and_deadline(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "benchmark.yml").read_text()
        inputs = workflow.split("    inputs:\n", 1)[1].split("\npermissions:", 1)[0]
        for name in (
            "tier",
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
        for tier in ("alpha", "prod"):
            self.assertIn(f"          - {tier}", inputs)
        for mode in ("auto", "simulation", "native-only", "both"):
            self.assertIn(f"          - {mode}", inputs)
        for preset in ("auto", "mini", "full"):
            self.assertIn(f"          - {preset}", inputs)
        step = workflow.split("        id: benchmark\n", 1)[1].split("      - name:", 1)[0]
        self.assertIn('--machine "$BENCHMARK_MACHINE" "${selection[@]}"', step)
        self.assertNotIn("${{ inputs.", step.split("        run: |", 1)[1], "inputs reach the shell only through the environment")

        # Execute the real shell tier-selection block with a fake uv/aws_alpha.sh to verify alpha and prod defaults.
        shell_body = textwrap.dedent(step.split("        run: |\n", 1)[1])
        shell_body = (
            shell_body
            .replace("${{ vars.DAPLAB_PROJECT }}", "db-forking")
            .replace("${{ vars.DAPLAB_OWNER }}", "ik2619")
            .replace("${{ vars.DAPLAB_ACCOUNT_ID }}", "123456789012")
        )
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "leaderboard").mkdir()
            recorded = root / "args.txt"
            stub_bin = root / "bin"
            stub_bin.mkdir()
            (stub_bin / "uv").write_text("#!/bin/bash\nexit 0\n")
            (stub_bin / "uv").chmod(0o755)
            runner_stub = root / "leaderboard" / "aws_alpha.sh"
            runner_stub.write_text(f"#!/bin/bash\nprintf '%s\\n' \"$@\" > {shlex.quote(str(recorded))}\n")
            runner_stub.chmod(0o755)

            base_env = {
                **os.environ,
                "PATH": f"{stub_bin}:{os.environ.get('PATH', '')}",
                "BENCHMARK_LANE": "all",
                "BENCHMARK_SYSTEMS": "dolt,matrixone",
                "ENGINE_COMMIT": "",
                "BENCHMARK_MACHINE": "",
                "BENCHMARK_PRESET": "auto",
                "BENCHMARK_MACRO_MODE": "auto",
                "BENCHMARK_INSTANCE_TYPE": "",
                "BENCHMARK_MAX_PARALLEL": "",
                "BENCHMARK_ROOT_GB": "",
                "BENCHMARK_DATA_GB": "",
                "BENCHMARK_AMI_ID": "",
                "BENCHMARK_BATCH_DEADLINE": "",
                "BENCHMARK_SCALES": "",
                "BENCHMARK_VERBS": "",
                "BENCHMARK_AXES": "",
                "BENCHMARK_MICRO_DEADLINE": "",
                "BENCHMARK_MACRO_DEADLINE": "",
                "BENCHMARK_RESUME": "false",
            }
            alpha_res = subprocess.run(
                ["bash", "-e", "-c", shell_body],
                cwd=root,
                env={**base_env, "BENCHMARK_TIER": "alpha"},
                capture_output=True,
                text=True,
            )
            self.assertEqual(alpha_res.returncode, 0, alpha_res.stderr)
            alpha_args = recorded.read_text().splitlines()
            self.assertIn("t3a.xlarge", alpha_args)
            self.assertEqual(alpha_args[alpha_args.index("--data-gb") + 1], "64")
            self.assertEqual(alpha_args[alpha_args.index("--preset") + 1], "mini")
            self.assertEqual(alpha_args[alpha_args.index("--macro-mode") + 1], "simulation")
            self.assertEqual(alpha_args[alpha_args.index("--scales") + 1], "1")
            self.assertEqual(alpha_args[alpha_args.index("--axes") + 1], "scale")
            self.assertEqual(alpha_args[alpha_args.index("--max-parallel") + 1], "6")
            self.assertEqual(alpha_args[alpha_args.index("--batch-deadline-min") + 1], "300")

            prod_res = subprocess.run(
                ["bash", "-e", "-c", shell_body],
                cwd=root,
                env={**base_env, "BENCHMARK_TIER": "prod"},
                capture_output=True,
                text=True,
            )
            self.assertEqual(prod_res.returncode, 0, prod_res.stderr)
            prod_args = recorded.read_text().splitlines()
            self.assertIn("c8i.4xlarge", prod_args)
            self.assertEqual(prod_args[prod_args.index("--data-gb") + 1], "500")
            self.assertEqual(prod_args[prod_args.index("--preset") + 1], "full")
            self.assertEqual(prod_args[prod_args.index("--macro-mode") + 1], "both")
            self.assertNotIn("--scales", prod_args)
            self.assertNotIn("--axes", prod_args)
            self.assertEqual(prod_args[prod_args.index("--macro-deadline-min") + 1], "120")
            self.assertEqual(prod_args[prod_args.index("--batch-deadline-min") + 1], "600")
            self.assertEqual(prod_args[prod_args.index("--max-parallel") + 1], "6")

            override_res = subprocess.run(
                ["bash", "-e", "-c", shell_body],
                cwd=root,
                env={**base_env, "BENCHMARK_TIER": "prod", "BENCHMARK_MACRO_MODE": "simulation", "BENCHMARK_AMI_ID": "ami-1234"},
                capture_output=True,
                text=True,
            )
            self.assertEqual(override_res.returncode, 0, override_res.stderr)
            override_args = recorded.read_text().splitlines()
            self.assertEqual(override_args[override_args.index("--macro-mode") + 1], "simulation")
            self.assertEqual(override_args[override_args.index("--ami-id") + 1], "ami-1234")
            self.assertIn("c8i.4xlarge", override_args)

            bad_res = subprocess.run(
                ["bash", "-e", "-c", shell_body],
                cwd=root,
                env={**base_env, "BENCHMARK_TIER": "invalid"},
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(bad_res.returncode, 0)

    def test_benchmark_runs_an_engine_pr_only_on_a_maintainer_request(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "benchmark.yml").read_text()
        step = workflow.split("        id: pr\n", 1)[1].split("      - name:", 1)[0]
        self.assertTrue(step.startswith("        if: inputs.engine_pr != ''\n"),
                        "a scheduled poll never runs unreviewed PR code")
        self.assertIn('engine_pr select --output "$GITHUB_OUTPUT" --pr "$ENGINE_PR" --tier "$BENCHMARK_TIER"', step)

    def test_workflows_take_credentials_from_actions_secrets_only(self) -> None:
        directory = Path(__file__).parents[1] / ".github" / "workflows"
        for path in sorted(directory.glob("*.yml")):
            text = path.read_text().lower()
            for word in ("bitwarden", "bw-", "bwsecret", "dots-bin", "keychain"):
                self.assertNotIn(word, text, f"{path.name} depends on one maintainer's secret store")
        benchmark = (directory / "benchmark.yml").read_text()
        self.assertEqual(benchmark.count("ENGINE_GITHUB_TOKEN: ${{ secrets.ENGINE_GITHUB_TOKEN }}"), 2,
                         "the steps that select a PR and report its status")

    def test_benchmark_publishes_data_through_the_frontend_runner(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "benchmark.yml").read_text()
        handoff, publish = workflow.split("\n  publish:\n", 1)
        self.assertIn("if: always() && steps.benchmark.outcome != 'skipped' && steps.pr.outputs.sha == ''", handoff,
                      "engine PR measurements never reach the published prod site")
        self.assertIn("data: ${{ steps.data.outcome }}", handoff)
        self.assertIn("needs: benchmark", publish)
        self.assertIn("if: always() && needs.benchmark.outputs.data == 'success'", publish)
        self.assertIn("runs-on: [self-hosted, branchbench-prod-frontend]", publish)
        self.assertIn("actions/download-artifact@", publish)
        for command in ("ssh ", "rsync ", "aws ", "aws_alpha", "checkout"):
            self.assertNotIn(command, publish)
        commands = textwrap.dedent(publish.split("run: |\n", 1)[1].split("          curl ", 1)[0])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            data, target = root / "prod data", root / "published site"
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
            environment = {**os.environ, "PROD_DATA": str(data)}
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

    def test_prod_frontend_workflow_only_deploys_the_site(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "prod-frontend.yml").read_text()
        self.assertIn("push:\n    branches: [main]", workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertIn("runs-on: [self-hosted, branchbench-prod-frontend]", workflow)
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

    def test_prod_frontend_cleanup_removes_only_retired_files_after_copy(self) -> None:
        workflow = (Path(__file__).parents[1] / ".github" / "workflows" / "prod-frontend.yml").read_text()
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
