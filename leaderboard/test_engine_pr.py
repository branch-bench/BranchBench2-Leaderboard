"""Engine PR selection, exact revisions, and the combined benchmark status."""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

from leaderboard import engine_pr


def pull(number: int = 1, sha: str = "a" * 40, state: str = "open") -> dict:
    return {"number": number, "state": state, "head": {"sha": sha}}


class Credentials(unittest.TestCase):
    def test_token_comes_from_the_environment_and_reaches_gh(self) -> None:
        answer = mock.Mock(returncode=0, stdout="{}", stderr="")
        with mock.patch.dict(os.environ, {"ENGINE_GITHUB_TOKEN": "engine-token"}), \
                mock.patch.object(engine_pr.subprocess, "run", return_value=answer) as run:
            engine_pr.GitHub().api("pulls/1")
        [request] = run.call_args_list
        self.assertEqual(request.args[0][:2], ["gh", "api"])
        self.assertEqual(request.kwargs["env"]["GH_TOKEN"], "engine-token")

    def test_missing_token_stops_before_any_request(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=True), mock.patch.object(engine_pr.subprocess, "run") as run:
            with self.assertRaisesRegex(RuntimeError, "ENGINE_GITHUB_TOKEN"):
                engine_pr.GitHub()
        run.assert_not_called()


class EnginePR(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.output = self.root / "output"
        patch = mock.patch.object(engine_pr, "PENDING", self.root / "pending.json")
        patch.start()
        self.addCleanup(patch.stop)
        self.prs = {1: pull()}
        self.files = [{"filename": "dblib/systems/new_database/connector.py", "status": "added"}]
        self.manifest = {"hosted": "no", "credentials": []}
        self.github = mock.Mock(spec=engine_pr.GitHub)
        self.github.api.side_effect = self.api

    def api(self, path: str, **_kwargs: object) -> dict | list:
        if path.startswith("contents/"):
            return {"content": base64.b64encode(json.dumps(self.manifest).encode()).decode()}
        if path.endswith("/files?per_page=100"):
            return self.files
        number = int(path.removeprefix("pulls/"))
        if number not in self.prs:
            raise ValueError(f"Engine resource not found: {path}")
        return self.prs[number]

    def test_requested_pr_queues_exact_sha_and_new_system_without_importing_it(self) -> None:
        campaign = engine_pr.select(self.github, self.output, 1)
        self.assertEqual(campaign, engine_pr.Campaign(1, "a" * 40, ("new_database",)))
        self.assertIn("systems=new_database\n", self.output.read_text())
        self.assertIn(f"sha={'a' * 40}\n", self.output.read_text())
        self.github.api.assert_any_call(f"contents/dblib/systems/new_database/system.json?ref={'a' * 40}")
        self.assertEqual(self.github.status.call_args.args[1], "pending")
        self.assertEqual(json.loads(engine_pr.PENDING.read_text())["systems"], ["new_database"])

    def test_selection_runs_only_the_requested_pr(self) -> None:
        self.prs[2] = pull(2, "b" * 40)
        self.assertEqual(engine_pr.select(self.github, self.output, 2).number, 2)
        with self.assertRaisesRegex(ValueError, "pulls/3"):
            engine_pr.select(self.github, self.output, 3)

    def test_cli_refuses_selection_without_a_pr_number(self) -> None:
        arguments = ["engine_pr", "select", "--output", str(self.output)]
        with mock.patch.object(sys, "argv", arguments), contextlib.redirect_stderr(io.StringIO()) as errors:
            with self.assertRaises(SystemExit):
                engine_pr.main()
        self.assertIn("select requires --output and --pr", errors.getvalue())
        self.assertFalse(self.output.exists())

    def test_closed_pr_cannot_start_a_pr_worker(self) -> None:
        self.prs[1] = pull(state="closed")
        with self.assertRaisesRegex(ValueError, "#1 is not open"):
            engine_pr.select(self.github, self.output, 1)
        self.github.status.assert_not_called()
        self.assertFalse(engine_pr.PENDING.exists())
        self.assertFalse(self.output.exists())

    def test_credentialed_or_hosted_system_cannot_start_a_pr_worker(self) -> None:
        for manifest in ({"hosted": "yes", "credentials": []}, {"hosted": "no", "credentials": ["SERVICE_KEY"]}):
            with self.subTest(manifest=manifest):
                self.manifest = manifest
                with self.assertRaisesRegex(ValueError, "reviewed credentialed run"):
                    engine_pr.select(self.github, self.output, 1)
                self.assertEqual(self.github.status.call_args.args[1], "error")
                self.assertFalse(engine_pr.PENDING.exists())
                self.assertFalse(self.output.exists())

    def test_api_failure_queues_nothing(self) -> None:
        def unavailable(path: str, **kwargs: object) -> dict | list:
            if path.startswith("contents/"):
                raise RuntimeError("GitHub unavailable")
            return self.api(path, **kwargs)

        self.github.api.side_effect = unavailable
        with self.assertRaisesRegex(RuntimeError, "GitHub unavailable"):
            engine_pr.select(self.github, self.output, 1)
        self.github.status.assert_not_called()
        self.assertFalse(engine_pr.PENDING.exists())

    def test_shared_change_uses_dolt_and_package_changes_are_deduplicated(self) -> None:
        self.assertEqual(engine_pr.changed_systems([
            {"filename": "macrobench/run.py", "status": "modified"},
            {"filename": "dblib/systems/removed/connector.py", "status": "removed"},
        ]), ("dolt_mysql",))
        self.assertEqual(engine_pr.changed_systems([
            {"filename": "dblib/systems/dolt/connector.py", "status": "modified"},
            {"filename": "dblib/systems/dolt/system.json", "status": "modified"},
            {"filename": "dblib/systems/new_database/connector.py", "status": "added"},
        ]), ("dolt", "new_database"))

    def test_combined_status_fails_for_every_non_successful_outcome(self) -> None:
        engine_pr.select(self.github, self.output, 1)
        for outcome in ("failure", "cancelled", "skipped", "success"):
            with self.subTest(outcome=outcome):
                engine_pr.finish(self.github, outcome)
                expected = "success" if outcome == "success" else "failure"
                self.assertEqual(self.github.status.call_args.args[:2], ("a" * 40, expected))
                self.assertEqual(self.github.status.call_args.kwargs["context"], "alpha / microbench + mini macrobench")

    def test_prod_tier_engine_pr_uses_prod_machine_label_and_status_context(self) -> None:
        campaign = engine_pr.select(self.github, self.output, 1, tier="prod")
        self.assertEqual(campaign.tier, "prod")
        self.assertTrue(campaign.machine.startswith("aws-prod-c8i.4xlarge-pr1-"))
        self.assertIn(f"machine={campaign.machine}\n", self.output.read_text())
        self.assertEqual(self.github.status.call_args.kwargs["context"], "prod / microbench + full macrobench")
        engine_pr.finish(self.github, "success")
        self.assertEqual(self.github.status.call_args.kwargs["context"], "prod / microbench + full macrobench")


if __name__ == "__main__":
    unittest.main()
