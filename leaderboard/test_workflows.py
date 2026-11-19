"""The controller prepares a complete Pages release. Hosted jobs check the UI and deploy it."""

from __future__ import annotations

import fnmatch
import os
import shlex
import shutil
import subprocess
import tarfile
import tempfile
import textwrap
import tomllib
import unittest
from pathlib import Path

from leaderboard import site
from leaderboard.validation import BOARD

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"


def step_script(workflow: str, name: str) -> str:
    """The shell block of one named step."""
    block = workflow.split(f"- name: {name}\n", 1)[1].split("        run: |\n", 1)[1]
    lines = []
    for line in block.splitlines():
        if line.strip() and not line.startswith(" " * 10):
            break
        lines.append(line)
    return textwrap.dedent("\n".join(lines))


class Scratch(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.bin = self.root / "bin"
        self.bin.mkdir()

    def stub(self, name: str, script: str) -> None:
        (self.bin / name).write_text(script)
        (self.bin / name).chmod(0o755)

    def shell(self, script: str, **environment: str) -> subprocess.CompletedProcess:
        env = {**os.environ, "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}", **environment}
        return subprocess.run(["bash", "-e", "-c", script], capture_output=True, text=True, env=env, cwd=self.root)


class Roles(unittest.TestCase):
    def test_engine_submodule_matches_the_installed_package_pin(self) -> None:
        revision = subprocess.check_output(["git", "rev-parse", ":engine"], cwd=ROOT, text=True).strip()
        url = subprocess.check_output(
            ["git", "config", "--file", ".gitmodules", "--get", "submodule.engine.url"], cwd=ROOT, text=True,
        ).strip()
        project = tomllib.loads((ROOT / "pyproject.toml").read_text())
        # The engine is named db-fork before its rename and branchbench after.
        pins = [d for d in project["project"]["dependencies"] if d.endswith(f" @ git+{url}@{revision}")]
        self.assertEqual(len(pins), 1, project["project"]["dependencies"])
        name = pins[0].split(" @ ", 1)[0]
        self.assertIn(name, ("db-fork", "branchbench"))
        lock = tomllib.loads((ROOT / "uv.lock").read_text())
        engine = next(package for package in lock["package"] if package["name"] == name)
        self.assertEqual(engine["source"]["git"], f"{url}?rev={revision}#{revision}")

    def test_only_publication_and_ui_workflows_run_here(self) -> None:
        self.assertEqual(sorted(path.name for path in WORKFLOWS.iterdir()),
                         ["import-results.yml", "prod-frontend.yml"])

    def test_the_importer_polls_and_never_benchmarks_or_follows_the_engine(self) -> None:
        workflow = (WORKFLOWS / "import-results.yml").read_text()
        triggers = workflow.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
        self.assertIn("  schedule:\n    - cron: '*/5 * * * *'\n", triggers)
        self.assertIn("  workflow_dispatch:\n", triggers)
        self.assertEqual([line for line in triggers.splitlines() if line.startswith("  ") and not line.startswith("   ")],
                         ["  schedule:", "  workflow_dispatch:"], "a schedule and a manual run, no trigger that needs another credential")
        self.assertIn("\npermissions:\n  contents: read\n", workflow)
        self.assertIn("\nconcurrency:\n  group: import-results\n  cancel-in-progress: false\n", workflow)
        for word in ("aws_alpha", "aws_runner", "aws_worker", "leaderboard.submit", "engine_pr", "submodule", "git push", "git commit", "ec2", "run-instances",
                     "secrets.", "ENGINE_GITHUB_TOKEN", "leaderboard.site", "npm "):
            self.assertNotIn(word, workflow, word)
        build, deploy = workflow.split("\n  deploy:\n", 1)
        self.assertIn("runs-on: [self-hosted, branchbench-controller]", build)
        self.assertIn("RESULTS_BUCKET: ${{ vars.RESULTS_BUCKET }}", build)
        self.assertIn("SITE_URL: ${{ steps.pages.outputs.base_url }}", build)
        self.assertIn("continue-on-error: true", build)
        self.assertIn("IMPORT_STATUS: ${{ steps.import.outcome }}", build)
        self.assertIn("name: github-pages", build)
        self.assertIn("needs: build", deploy)
        self.assertIn("runs-on: ubuntu-latest", deploy)
        self.assertIn("pages: write", deploy)
        self.assertIn("id-token: write", deploy)
        self.assertIn("actions/deploy-pages@", deploy)
        for word in ("branchbench-prod-frontend", "/var/www", "nginx"):
            self.assertNotIn(word, workflow)
        for word in ("if:", "checkout", "aws ", "ssh ", "uv ", "RESULTS_BUCKET"):
            self.assertNotIn(word, deploy, word)

    def test_no_workflow_reads_one_maintainers_secret_store(self) -> None:
        for path in sorted(WORKFLOWS.glob("*.yml")):
            text = path.read_text().lower()
            for word in ("bitwarden", "bw-", "bwsecret", "dots-bin", "keychain"):
                self.assertNotIn(word, text, f"{path.name} depends on one maintainer's secret store")

    def test_ui_checks_run_on_a_hosted_runner_without_publishing(self) -> None:
        workflow = (WORKFLOWS / "prod-frontend.yml").read_text()
        self.assertIn("  push:\n    branches: [main]\n    paths:\n", workflow)
        self.assertIn("  workflow_dispatch:\n", workflow)
        for word in ("pull_request", "schedule:", "leaderboard.verbs", "leaderboard.run_macro", "leaderboard.import_results",
                     "leaderboard.submit", "aws ", "aws_alpha", "aws_runner", "ssh ", "scp ", "rsync ", "s3", "RESULTS_BUCKET"):
            self.assertNotIn(word, workflow, word)
        self.assertIn("runs-on: ubuntu-latest", workflow)
        for check in ("npm ci", "npm run typecheck", "npm run lint", "npm run format:check", "npm test", "npm run build",
                      "git diff --exit-code -- leaderboard/js/leaderboard.js"):
            self.assertIn(check, workflow)
        for word in ("self-hosted", "actions/deploy-pages@", "/var/www", "nginx"):
            self.assertNotIn(word, workflow)

    def test_a_change_to_any_public_ui_file_starts_the_ui_checks_and_an_importer_change_does_not(self) -> None:
        workflow = (WORKFLOWS / "prod-frontend.yml").read_text()
        block = workflow.split("    paths:\n", 1)[1].split("  workflow_dispatch:", 1)[0]
        patterns = [line.strip().removeprefix("- ") for line in block.splitlines() if line.strip()]
        matches = lambda path: any(fnmatch.fnmatch(path, pattern.replace("/**", "/*")) for pattern in patterns)
        for relative in site.PAGES["alpha"]:
            self.assertTrue(matches(f"leaderboard/{relative}"), relative)
        for source in ("leaderboard/frontend/src/app/App.tsx", "package-lock.json", ".github/workflows/prod-frontend.yml"):
            self.assertTrue(matches(source), source)
        for other in ("leaderboard/import_results.py", "leaderboard/build_macro.py", ".github/workflows/import-results.yml",
                      "docs/README.md", "leaderboard/dolt/macro/20261111/bb_00000001.json", "pyproject.toml"):
            self.assertFalse(matches(other), other)


class ImportStep(Scratch):
    """The controller step: one credential lookup, and the keys reach the importer only."""

    SECRET = "wJalrFAKESECRETVALUE"

    def setUp(self) -> None:
        super().setUp()
        self.script = step_script((WORKFLOWS / "import-results.yml").read_text(), "Import completed results")
        self.calls, self.seen = self.root / "aws-calls", self.root / "importer-saw"
        self.stub("aws", f"""#!/bin/bash
printf '%s\\n' "$*" >> {shlex.quote(str(self.calls))}
[ -z "${{FAKE_AWS_FAILS:-}}" ] || {{ echo 'credential process failed' >&2; exit 255; }}
echo 'export AWS_ACCESS_KEY_ID=AKIAFAKEKEYID'
echo 'export AWS_SECRET_ACCESS_KEY={self.SECRET}'
""")
        self.stub("uv", f"""#!/bin/bash
[ "$1" = run ] || exit 0
{{
  printf 'key=%s\\nsecret=%s\\nprofile=%s\\nregion=%s\\n' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" "${{AWS_PROFILE-unset}}" "$AWS_REGION"
  printf 'arg=%s\\n' "$@"
}} > {shlex.quote(str(self.seen))}
""")
        self.environment = {
            "AWS_PROFILE": "daplab", "AWS_REGION": "us-east-1", "RESULTS_BUCKET": "results-bucket", "SITE_URL": "https://board.example",
            "RUNNER_TEMP": str(self.root), "GITHUB_RUN_ID": "77", "GITHUB_RUN_ATTEMPT": "1", "HOME": str(self.root / "home"),
        }

    def test_the_profile_is_resolved_once_and_only_the_importer_gets_the_keys(self) -> None:
        result = self.shell(self.script, **self.environment)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.calls.read_text().splitlines(), ["configure export-credentials --format env"],
                         "one credential lookup, whatever the number of downloads")
        seen = self.seen.read_text().splitlines()
        self.assertEqual(seen[:4], ["key=AKIAFAKEKEYID", f"secret={self.SECRET}", "profile=unset", "region=us-east-1"],
                         "the importer uses the exported keys and no profile, so the aws CLI resolves nothing again")
        arguments = [line.removeprefix("arg=") for line in seen[4:]]
        self.assertEqual(arguments[arguments.index("leaderboard.import_results") + 1:], [
            "--bucket", "results-bucket", "--live", "https://board.example",
            "--state", f"{self.root / 'home'}/.branchbench/import-results", "--republish", "--out", str(self.root / "results-77-1"),
        ])
        self.assertNotIn(self.SECRET, result.stdout + result.stderr, "no key in the log")

    def test_a_failed_credential_lookup_stops_before_the_importer(self) -> None:
        result = self.shell(self.script, **self.environment, FAKE_AWS_FAILS="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.seen.exists())


class PackageStep(Scratch):
    def setUp(self) -> None:
        super().setUp()
        self.script = step_script((WORKFLOWS / "import-results.yml").read_text(),
                                  "Package the public site and one progress observation")
        self.stub("git", "#!/bin/sh\necho 0123456789abcdef0123456789abcdef01234567\n")
        self.stub("uv", """#!/bin/sh
[ "$6" = leaderboard.pages ] || exit 1
printf '%s\n' "$@" > "$RUNNER_TEMP/package-args"
[ -z "${FAIL_PACKAGE:-}" ] || exit 1
while [ "$1" != --out ]; do shift; done
mkdir "$2"
echo current > "$2/progress.json"
""")
        self.env = {"RUNNER_TEMP": str(self.root), "GITHUB_RUN_ID": "77", "GITHUB_RUN_ATTEMPT": "1",
                    "HOME": str(self.root / "home"), "SITE_URL": "https://board.example/project"}

    def test_a_poll_packages_one_report_even_if_result_import_failed(self) -> None:
        for status, expected in (("success", str(self.root / "results-77-1")), ("failure", self.env["SITE_URL"])):
            with self.subTest(status=status):
                attempt = "1" if status == "success" else "2"
                result = self.shell(self.script, **{**self.env, "GITHUB_RUN_ATTEMPT": attempt}, IMPORT_STATUS=status)
                self.assertEqual(result.returncode, 0, result.stderr)
                args = (self.root / "package-args").read_text().splitlines()
                self.assertEqual(args[args.index("--data") + 1], expected)
                self.assertEqual(args[args.index("--runs") + 1], str(self.root / "home/.branchbench/submit-runs"))
                with tarfile.open(self.root / "artifact.tar") as archive:
                    self.assertEqual([m.name for m in archive if m.isfile()], ["./progress.json"])

    def test_a_failed_package_does_not_create_an_artifact(self) -> None:
        result = self.shell(self.script, **self.env, IMPORT_STATUS="failure", FAIL_PACKAGE="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.root / "artifact.tar").exists())


class UiBuild(unittest.TestCase):
    """Public UI files included in the Pages release."""

    REVISION = "0123456789abcdef0123456789abcdef01234567"

    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)

    def test_the_ui_files_carry_the_commit_and_no_data(self) -> None:
        out = site.write_ui("alpha", self.root / "ui", self.REVISION)
        self.assertEqual(sorted(tree_names(out)), sorted(site.PAGES["alpha"]))
        page = (out / "index.html").read_text()
        self.assertIn(f'<script src="js/leaderboard.js?v={self.REVISION}"></script>', page)
        self.assertIn(f'<link rel="stylesheet" href="styles.css?v={self.REVISION}">', page)
        self.assertIn('<script src="data.js"></script>', page, "the indexes can change without a new UI revision")
        self.assertEqual((out / "js" / "leaderboard.js").read_bytes(), (BOARD / "js" / "leaderboard.js").read_bytes())

    def test_the_command_writes_a_new_directory_only(self) -> None:
        out = self.root / "ui"
        self.assertEqual(site.main(["--phase", "alpha", "--ui-only", str(out), "--revision", self.REVISION]), 0)
        self.assertFalse((out / "data.js").exists() or (out / "macro-data.js").exists())
        self.assertEqual(site.main(["--phase", "alpha", "--ui-only", str(out), "--revision", self.REVISION]), 2, "an existing directory is refused")
        self.assertEqual(site.main(["--phase", "alpha", "--ui-only", str(self.root / "other"), "--revision", "main"]), 2)
        with self.assertRaises(SystemExit):
            site.main(["--phase", "alpha", "--ui-only", str(self.root / "third")])


def tree_names(root: Path) -> list[str]:
    return [path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()]


if __name__ == "__main__":
    unittest.main()
