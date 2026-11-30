"""The two Actions workflows of this repository stay within their roles. import-results
reads the results bucket and publishes data. prod-frontend deploys UI files. Benchmarks
run in the BranchBench2 repository, so nothing here launches compute.

The shell of each workflow step runs here for real, against scratch directories and
stand-in aws, uv and curl commands."""

from __future__ import annotations

import fnmatch
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import textwrap
import tomllib
import unittest
from pathlib import Path

from leaderboard import site
from leaderboard.validation import BOARD

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
RECORD = "dolt/macro/20261111/bb_00000001.json"
CAMPAIGN = "dolt/macro/20261111/campaign_00000001.json"
VERBS = "dolt/verbs/20261111/bb_00000002.json"
# Answers http://127.0.0.1/<path> from the directory in $FAKE_SITE, as nginx answers from its root.
CURL = """#!/bin/bash
out=/dev/null
while [ $# -gt 1 ]; do
  [ "$1" != -o ] || out=$2
  shift
done
[ -z "${FAKE_CURL_DOWN:-}" ] || exit 7
file=$FAKE_SITE/${1#http://127.0.0.1/}
[ -f "$file" ] || exit 22
[ "$out" = /dev/null ] || cat "$file" > "$out"
"""


def step_script(workflow: str, name: str) -> str:
    """The shell block of one named step."""
    block = workflow.split(f"- name: {name}\n", 1)[1].split("        run: |\n", 1)[1]
    lines = []
    for line in block.splitlines():
        if line.strip() and not line.startswith(" " * 10):
            break
        lines.append(line)
    return textwrap.dedent("\n".join(lines))


def write(root: Path, files: dict[str, str]) -> None:
    for relative, content in files.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)


def tree(root: Path) -> dict[str, str]:
    """Every file under a directory with its content, read through symlinks."""
    return {path.relative_to(root).as_posix(): path.read_text() for path in sorted(root.rglob("*")) if path.is_file()}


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
        self.assertIn(f"db-fork @ git+{url}@{revision}", project["project"]["dependencies"])
        lock = tomllib.loads((ROOT / "uv.lock").read_text())
        engine = next(package for package in lock["package"] if package["name"] == "db-fork")
        self.assertEqual(engine["source"]["git"], f"{url}?rev={revision}#{revision}")

    def test_this_repository_holds_the_importer_and_the_ui_deploy_only(self) -> None:
        self.assertEqual(sorted(path.name for path in WORKFLOWS.iterdir()), ["import-results.yml", "prod-frontend.yml"])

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
        importer, publisher = workflow.split("\n  publish:\n", 1)
        self.assertIn("runs-on: [self-hosted, branchbench-controller]", importer)
        self.assertIn("RESULTS_BUCKET: ${{ vars.RESULTS_BUCKET }}", importer)
        self.assertIn("runs-on: [self-hosted, branchbench-prod-frontend]", publisher)
        self.assertIn("if: needs.import.outputs.changed == 'true'", publisher, "an unchanged poll needs no frontend runner")
        self.assertIn("permissions: {}", publisher)
        for word in ("checkout", "aws ", "ssh ", "rsync ", "uv ", "RESULTS_BUCKET"):
            self.assertNotIn(word, publisher, word)

    def test_no_workflow_reads_one_maintainers_secret_store(self) -> None:
        for path in sorted(WORKFLOWS.glob("*.yml")):
            text = path.read_text().lower()
            for word in ("bitwarden", "bw-", "bwsecret", "dots-bin", "keychain"):
                self.assertNotIn(word, text, f"{path.name} depends on one maintainer's secret store")

    def test_a_skipped_measurement_publish_does_not_skip_progress_publication(self) -> None:
        workflow = (WORKFLOWS / "import-results.yml").read_text()
        reader, publisher = workflow.split("\n  read-progress:\n", 1)[1].split("\n  publish-progress:\n", 1)
        self.assertIn("needs: [import, publish]\n    if: ${{ !cancelled() }}", reader)
        self.assertIn("if: ${{ !cancelled() && needs['read-progress'].result == 'success' }}", publisher.split("\n  publish:\n")[0])
        self.assertIn("needs: publish-progress\n    if: ${{ !cancelled() && needs['publish-progress'].result == 'success' }}", publisher)

    def test_the_ui_deploy_builds_on_the_controller_and_only_copies_on_the_frontend_host(self) -> None:
        workflow = (WORKFLOWS / "prod-frontend.yml").read_text()
        self.assertIn("  push:\n    branches: [main]\n    paths:\n", workflow)
        self.assertIn("  workflow_dispatch:\n", workflow)
        for word in ("pull_request", "schedule:", "leaderboard.verbs", "leaderboard.run_macro", "leaderboard.import_results",
                     "leaderboard.submit", "aws ", "aws_alpha", "aws_runner", "ssh ", "scp ", "rsync ", "s3", "RESULTS_BUCKET"):
            self.assertNotIn(word, workflow, word)
        build, deploy = workflow.split("\n  deploy:\n", 1)
        self.assertIn("runs-on: [self-hosted, branchbench-controller]", build.split("\njobs:\n", 1)[1])
        for check in ("npm ci", "npm run typecheck", "npm run lint", "npm run format:check", "npm test", "npm run build",
                      "git diff --exit-code -- leaderboard/js/leaderboard.js"):
            self.assertIn(check, build)
        self.assertIn("runs-on: [self-hosted, branchbench-prod-frontend]", deploy)
        self.assertIn("needs: build", deploy)
        for word in ("checkout", "setup-node", "npm ", "uv ", "python"):
            self.assertNotIn(word, deploy, f"the 1 GiB frontend host must not run {word.strip()}")

    def test_a_change_to_any_deployed_ui_file_starts_the_ui_deploy_and_an_importer_change_does_not(self) -> None:
        workflow = (WORKFLOWS / "prod-frontend.yml").read_text()
        block = workflow.split("    paths:\n", 1)[1].split("  workflow_dispatch:", 1)[0]
        patterns = [line.strip().removeprefix("- ") for line in block.splitlines() if line.strip()]
        matches = lambda path: any(fnmatch.fnmatch(path, pattern.replace("/**", "/*")) for pattern in patterns)
        for relative in site.PAGES["alpha"]:
            self.assertTrue(matches(f"leaderboard/{relative}"), relative)
        for source in ("leaderboard/frontend/src/app/App.tsx", "package-lock.json", ".github/workflows/prod-frontend.yml"):
            self.assertTrue(matches(source), source)
        for other in ("leaderboard/import_results.py", "leaderboard/build_macro.py", ".github/workflows/import-results.yml",
                      "README.md", "leaderboard/dolt/macro/20261111/bb_00000001.json", "pyproject.toml"):
            self.assertFalse(matches(other), other)


class ImportStep(Scratch):
    """The controller step: one credential lookup, and the keys reach the importer only."""

    SECRET = "wJalrFAKESECRETVALUE"

    def setUp(self) -> None:
        super().setUp()
        self.script = step_script((WORKFLOWS / "import-results.yml").read_text(), "Import completed runs and build the site data")
        self.calls, self.seen, self.output = self.root / "aws-calls", self.root / "importer-saw", self.root / "github-output"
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
echo changed=true >> "$GITHUB_OUTPUT"
""")
        self.environment = {
            "AWS_PROFILE": "daplab", "AWS_REGION": "us-east-1", "RESULTS_BUCKET": "results-bucket", "SITE_URL": "https://board.example",
            "REPUBLISH": "false", "IMPORT_OUT": str(self.root / "import-data"), "GITHUB_OUTPUT": str(self.output), "HOME": str(self.root / "home"),
        }
        write(self.root / "import-data", {"stale.js": "from an earlier run"})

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
            "--state", f"{self.root / 'home'}/.branchbench/import-results", "--out", str(self.root / "import-data"),
            "--output", str(self.output),
        ])
        self.assertFalse((self.root / "import-data").exists(), "an earlier output directory is removed before the import")
        self.assertEqual(self.output.read_text(), "changed=true\n")
        self.assertNotIn(self.SECRET, result.stdout + result.stderr + self.output.read_text(), "no key in the log or the step output")
        self.assertNotIn(str(self.root / "home"), str(ROOT), "the state directory is outside the checkout")

    def test_a_manual_republish_reaches_the_importer(self) -> None:
        result = self.shell(self.script, **{**self.environment, "REPUBLISH": "true"})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.seen.read_text().splitlines()[-1], "arg=--republish")

    def test_a_failed_credential_lookup_stops_before_the_importer(self) -> None:
        result = self.shell(self.script, **self.environment, FAKE_AWS_FAILS="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.seen.exists())
        self.assertFalse(self.output.exists())


class PagesStep(Scratch):
    def setUp(self) -> None:
        super().setUp()
        workflow = (WORKFLOWS / "import-results.yml").read_text()
        self.file_list = step_script(workflow, "List the public files for GitHub Pages")
        self.site = self.root / "nginx"
        self.stage = step_script(workflow, "Stage the public nginx files for GitHub Pages").replace(
            "/var/www/html", shlex.quote(str(self.site)))
        self.stub("uv", f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -\n")
        self.output = self.root / "output"
        self.env = {"SITE_URL": str(self.site), "RUNNER_TEMP": str(self.root),
                    "GITHUB_OUTPUT": str(self.output), "PYTHONPATH": str(ROOT)}
        self.public = {name: name for name in site.PAGES["prod"]}
        self.public.update({"progress.json": "current report", VERBS: "micro", CAMPAIGN: "macro", RECORD: "attempt"})
        write(self.site, {**self.public, "run.html": "local UI", "dolt/verbs/20261111/bb_00000009.json": "retired"})
        verbs = [{"source": VERBS}]
        campaigns = [{"source": CAMPAIGN, "attempts": {"s1": {"source": RECORD}}}]
        self.indexes = {
            "data.js": f"const verbs = {json.dumps(verbs)};\n",
            "macro-data.js": f"const macroCampaigns = {json.dumps(campaigns)};\n",
        }
        write(self.site / "_data" / "current", self.indexes)
        for name in self.indexes:
            (self.site / name).symlink_to(Path("_data/current") / name)
        (self.root / "benchmark-progress").mkdir()

    def stage_files(self) -> subprocess.CompletedProcess:
        shutil.copyfile(self.root / "pages-files.txt", self.root / "benchmark-progress" / "pages-files.txt")
        return self.shell(self.stage, **self.env)

    def test_snapshot_contains_only_served_ui_indexes_progress_and_linked_records(self) -> None:
        listing = self.shell(self.file_list, **self.env)
        self.assertEqual(listing.returncode, 0, listing.stderr)
        staged = self.stage_files()
        self.assertEqual(staged.returncode, 0, staged.stderr)
        folder = Path(self.output.read_text().strip().removeprefix("path="))
        self.assertEqual(tree(folder), {**self.public, **self.indexes})
        self.assertFalse(any(path.is_symlink() for path in folder.rglob("*")))

        self.output.unlink()
        (self.site / RECORD).unlink()
        self.assertNotEqual(self.stage_files().returncode, 0)
        self.assertFalse(self.output.exists(), "a missing linked attempt must not produce a Pages artifact")

    def test_an_invalid_index_cannot_publish_an_unrelated_file(self) -> None:
        (self.site / "data.js").write_text('const verbs = [{"source":"run.html"}];\n')
        self.assertNotEqual(self.shell(self.file_list, **self.env).returncode, 0)
        self.assertNotEqual(self.stage_files().returncode, 0)
        self.assertFalse(self.output.exists())


class PublishStep(Scratch):
    """The frontend step: additive records, both indexes switched together, a way back."""

    def setUp(self) -> None:
        super().setUp()
        self.site, self.data = self.root / "published site", self.root / "import-data"
        self.site.mkdir()
        workflow = (WORKFLOWS / "import-results.yml").read_text()
        self.script = step_script(workflow, "Publish the data to nginx").replace("/var/www/html", shlex.quote(str(self.site)))
        self.stub("curl", CURL)
        self.ui = {"index.html": "ui page", "js/leaderboard.js": "ui script", "styles.css": "ui style"}
        write(self.site, self.ui)

    def artifact(self, files: dict[str, str]) -> None:
        shutil.rmtree(self.data, ignore_errors=True)
        write(self.data, files)

    def publish(self, run: str = "77", **environment: str) -> subprocess.CompletedProcess:
        return self.shell(self.script, IMPORT_DATA=str(self.data), FAKE_SITE=str(self.site), GITHUB_RUN_ID=run, GITHUB_RUN_ATTEMPT="1",
                          **environment)

    def served(self) -> tuple[str, str]:
        return (self.site / "data.js").read_text(), (self.site / "macro-data.js").read_text()

    def test_a_new_host_gets_the_data_and_keeps_its_ui(self) -> None:
        self.artifact({"data.js": "data 1", "macro-data.js": "macro 1", RECORD: "attempt", CAMPAIGN: "campaign", VERBS: "verbs"})
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.served(), ("data 1", "macro 1"))
        for name in ("data.js", "macro-data.js"):
            self.assertEqual(os.readlink(self.site / name), f"_data/current/{name}")
        self.assertEqual(os.readlink(self.site / "_data" / "current"), "77-1", "one link names the release that both indexes come from")
        for relative, content in {RECORD: "attempt", CAMPAIGN: "campaign", VERBS: "verbs", **self.ui}.items():
            self.assertEqual((self.site / relative).read_text(), content, relative)

    def test_a_host_with_plain_indexes_switches_and_keeps_the_old_pair_and_every_old_record(self) -> None:
        kept = {"dolt/macro/20261101/bb_0000000a.json": "old attempt", "dolt/verbs/20261101/bb_0000000b.json": "old verbs",
                "dolt/results/20261027/legacy.json": "old result", RECORD: "attempt"}
        write(self.site, {"data.js": "live data", "macro-data.js": "live macro", **kept})
        self.artifact({"data.js": "data 1", "macro-data.js": "macro 1", RECORD: "attempt", CAMPAIGN: "campaign"})
        result = self.publish()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.served(), ("data 1", "macro 1"))
        self.assertEqual(tree(self.site / "_data" / "before-77-1"), {"data.js": "live data", "macro-data.js": "live macro"})
        for relative, content in {**kept, CAMPAIGN: "campaign", **self.ui}.items():
            self.assertEqual((self.site / relative).read_text(), content, relative)

        self.artifact({"data.js": "data 2", "macro-data.js": "macro 2"})
        result = self.publish(run="78")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.served(), ("data 2", "macro 2"))
        self.assertEqual(sorted(path.name for path in (self.site / "_data").iterdir()), ["77-1", "78-1", "current"],
                         "this release and the one before it stay; older ones go")
        self.assertEqual(tree(self.site / "_data" / "77-1"), {"data.js": "data 1", "macro-data.js": "macro 1"})

    def test_both_indexes_change_in_one_step_or_not_at_all(self) -> None:
        write(self.site, {"data.js": "live data", "macro-data.js": "live macro"})
        self.artifact({"data.js": "data 1", "macro-data.js": "macro 1"})
        self.assertEqual(self.publish().returncode, 0)
        # The second publication fails exactly at the switch of the release link.
        self.stub("perl", f"""#!/bin/bash
case "$*" in *current.next*) [ "$(readlink "{self.site}/_data/current.next")" != 78-1 ] || exit 1 ;; esac
exec /usr/bin/perl "$@"
""")
        self.artifact({"data.js": "data 2", "macro-data.js": "macro 2", RECORD: "attempt"})
        result = self.publish(run="78")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.served(), ("data 1", "macro 1"), "no index of the failed release is served")
        (self.bin / "perl").unlink()
        result = self.publish(run="79")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.served(), ("data 2", "macro 2"))

    def test_when_nginx_does_not_serve_the_release_the_previous_pair_returns(self) -> None:
        write(self.site, {"data.js": "live data", "macro-data.js": "live macro"})
        self.artifact({"data.js": "data 1", "macro-data.js": "macro 1", RECORD: "attempt"})
        result = self.publish(FAKE_CURL_DOWN="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("previous indexes are back", result.stderr)
        self.assertEqual(self.served(), ("live data", "live macro"))
        self.assertFalse((self.site / "_data" / "77-1").exists())

        fresh = self.root / "new host"
        fresh.mkdir()
        script = self.script.replace(shlex.quote(str(self.site)), shlex.quote(str(fresh)))
        result = self.shell(script, IMPORT_DATA=str(self.data), FAKE_SITE=str(fresh), GITHUB_RUN_ID="77", GITHUB_RUN_ATTEMPT="1",
                            FAKE_CURL_DOWN="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((fresh / "data.js").exists() or (fresh / "macro-data.js").exists() or (fresh / "data.js").is_symlink())

    def test_a_published_record_is_never_replaced(self) -> None:
        write(self.site, {"data.js": "live data", "macro-data.js": "live macro", RECORD: "the published attempt"})
        self.artifact({"data.js": "data 1", "macro-data.js": "macro 1", RECORD: "another attempt", CAMPAIGN: "campaign"})
        before = tree(self.site)
        result = self.publish()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"{RECORD} is already published with other content.", result.stderr)
        self.assertEqual(tree(self.site), before, "nothing is written when one record conflicts")

    def test_an_artifact_with_anything_but_data_is_refused_before_a_write(self) -> None:
        write(self.site, {"data.js": "live data", "macro-data.js": "live macro"})
        before = tree(self.site)
        indexes = {"data.js": "data 1", "macro-data.js": "macro 1"}
        for name, extra in {
            "a page": {"index.html": "not data"},
            "a script": {"js/leaderboard.js": "not data"},
            "a record outside the layout": {"dolt/results/20261111/bb_00000001.json": "x"},
            "a note beside a record": {"dolt/macro/20261111/notes.txt": "x"},
            "a path into the release store": {"_data/current/data.js": "x"},
        }.items():
            with self.subTest(name):
                self.artifact({**indexes, **extra})
                result = self.publish()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("not measurement data", result.stderr)
                self.assertEqual(tree(self.site), before)
        with self.subTest("a symlink"):
            self.artifact(indexes)
            (self.data / "dolt" / "macro" / "20261111").mkdir(parents=True)
            (self.data / RECORD).symlink_to(self.site / "index.html")
            self.assertNotEqual(self.publish().returncode, 0)
            self.assertEqual(tree(self.site), before)
        for missing in indexes:
            with self.subTest(f"no {missing}"):
                self.artifact({name: content for name, content in indexes.items() if name != missing})
                self.assertNotEqual(self.publish().returncode, 0)
                self.assertEqual(tree(self.site), before)


class UiBuild(unittest.TestCase):
    """What the controller hands to the frontend host: UI files only."""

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
        self.assertIn('<script src="data.js"></script>', page, "the indexes change without a deploy, so they carry no deploy stamp")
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


class UiDeployStep(Scratch):
    """The frontend step of the UI deploy: it replaces UI files and never touches measurement data."""

    RETIRED = (*(f"js/{name}.js" for name in ("vendor", "controls", "dom", "details", "scenes", "micro", "macro", "hardware",
                                              "matrix", "analysis", "app")),
               "vendor.css", "architecture.html", "workflow-diagrams/rl_env.png", "fonts/roboto-latin-variable.woff2", "fonts/Roboto-OFL.txt")

    def setUp(self) -> None:
        super().setUp()
        self.site, self.ui = self.root / "published site", self.root / "prod-frontend-ui"
        workflow = (WORKFLOWS / "prod-frontend.yml").read_text()
        self.script = step_script(workflow, "Deploy frontend code to nginx").replace("/var/www/html", shlex.quote(str(self.site)))
        self.stub("curl", "#!/bin/bash\nexit 0\n")
        self.new = {"index.html": "new page", "js/leaderboard.js": "new script", "styles.css": "new style", "fonts/fira.woff2": "font"}
        write(self.ui, self.new)

    def deploy(self) -> subprocess.CompletedProcess:
        return self.shell(self.script, UI=str(self.ui))

    def test_a_deploy_replaces_ui_files_and_leaves_every_measurement_in_place(self) -> None:
        data = {
            "_data/78-1/data.js": "data", "_data/78-1/macro-data.js": "macro", "_data/77-1/data.js": "older data",
            RECORD: "attempt", CAMPAIGN: "campaign", VERBS: "verbs",
            "dolt/results/20261027/legacy.json": "a result of the retired connector lane",
            "ik_db/results/20261027/legacy.json": "another one",
        }
        other = {"js/unrelated.js": "kept", "js/nested/app.js": "kept", "custom.css": "kept", "fonts/custom.woff2": "kept"}
        write(self.site, {**data, **other, "index.html": "old page", "js/leaderboard.js": "old script",
                          **{relative: "retired" for relative in self.RETIRED}})
        (self.site / "_data" / "current").symlink_to("78-1")
        for name in ("data.js", "macro-data.js"):
            (self.site / name).symlink_to(f"_data/current/{name}")
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        for relative, content in {**data, **other, **self.new}.items():
            self.assertEqual((self.site / relative).read_text(), content, relative)
        self.assertEqual(((self.site / "data.js").read_text(), (self.site / "macro-data.js").read_text()), ("data", "macro"))
        self.assertEqual(os.readlink(self.site / "data.js"), "_data/current/data.js", "the index links survive a UI deploy")
        for relative in self.RETIRED:
            self.assertFalse((self.site / relative).exists(), relative)

    def test_a_deploy_keeps_plain_index_files_of_a_host_that_never_imported(self) -> None:
        write(self.site, {"data.js": "live data", "macro-data.js": "live macro", RECORD: "attempt"})
        self.assertEqual(self.deploy().returncode, 0)
        self.assertEqual({name: (self.site / name).read_text() for name in ("data.js", "macro-data.js", RECORD)},
                         {"data.js": "live data", "macro-data.js": "live macro", RECORD: "attempt"})

    def test_a_deploy_to_a_new_host_creates_no_index_and_no_record(self) -> None:
        self.site.mkdir()
        result = self.deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(tree(self.site), self.new, "the page waits for import-results to publish its data")

    def test_an_artifact_with_measurement_data_is_refused(self) -> None:
        write(self.site, {"data.js": "live data", "index.html": "old page", "vendor.css": "retired"})
        before = tree(self.site)
        for name, extra in {"an index": {"data.js": "built"}, "the other index": {"macro-data.js": "built"},
                            "a macro record": {RECORD: "x"}, "a verbs record": {VERBS: "x"}}.items():
            with self.subTest(name):
                shutil.rmtree(self.ui)
                write(self.ui, {**self.new, **extra})
                result = self.deploy()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("holds measurement data", result.stderr)
                self.assertEqual(tree(self.site), before)

    def test_retired_files_stay_until_the_new_files_are_copied(self) -> None:
        write(self.site, {relative: "keep until replacement succeeds" for relative in self.RETIRED})
        shutil.rmtree(self.ui)
        self.assertNotEqual(self.deploy().returncode, 0)
        for relative in self.RETIRED:
            self.assertEqual((self.site / relative).read_text(), "keep until replacement succeeds")


if __name__ == "__main__":
    unittest.main()
