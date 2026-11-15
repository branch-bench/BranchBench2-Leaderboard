"""Engine PR selection, exact revisions, and the combined benchmark status."""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from leaderboard import engine_pr


def pull(number: int = 1, sha: str = "a" * 40, association: str = "MEMBER") -> dict:
    return {"number": number, "head": {"sha": sha}, "author_association": association, "labels": []}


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
        for name, filename in (("STATE", "seen.json"), ("PENDING", "pending.json")):
            patch = mock.patch.object(engine_pr, name, self.root / filename)
            patch.start()
            self.addCleanup(patch.stop)
        self.prs = [pull()]
        self.files = [{"filename": "dblib/systems/new_database/connector.py", "status": "added"}]
        self.manifest = {"hosted": "no", "credentials": []}
        self.github = mock.Mock(spec=engine_pr.GitHub)
        self.github.api.side_effect = self.api

    def api(self, path: str, **_kwargs: object) -> dict | list:
        if path.startswith("pulls?"):
            return self.prs
        if path.startswith("pulls/"):
            return self.files
        if path.startswith("contents/"):
            return {"content": base64.b64encode(json.dumps(self.manifest).encode()).decode()}
        raise AssertionError(f"unexpected API request: {path}")

    def ready(self, seen: dict | None = None) -> None:
        engine_pr.save(engine_pr.STATE, seen or {})

    def test_first_poll_baselines_existing_heads_without_running_them(self) -> None:
        self.assertIsNone(engine_pr.select(self.github, self.output))
        self.assertEqual(json.loads(engine_pr.STATE.read_text()), {"1": "a" * 40})
        self.github.status.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_new_pr_queues_exact_sha_and_new_system_without_importing_it(self) -> None:
        self.ready()
        campaign = engine_pr.select(self.github, self.output)
        self.assertEqual(campaign, engine_pr.Campaign(1, "a" * 40, ("new_database",)))
        self.assertIn("systems=new_database\n", self.output.read_text())
        self.assertIn(f"sha={'a' * 40}\n", self.output.read_text())
        self.github.api.assert_any_call(f"contents/dblib/systems/new_database/system.json?ref={'a' * 40}")
        self.assertEqual(self.github.status.call_args.args[1], "pending")
        self.assertEqual(json.loads(engine_pr.STATE.read_text()), {}, "only finished runs mark a head as seen")
        self.assertEqual(json.loads(engine_pr.PENDING.read_text())["systems"], ["new_database"])

    def test_finished_head_is_skipped_but_new_revision_runs(self) -> None:
        self.ready({"1": "a" * 40})
        self.assertIsNone(engine_pr.select(self.github, self.output))
        self.prs[0]["head"]["sha"] = "b" * 40
        self.assertEqual(engine_pr.select(self.github, self.output).sha, "b" * 40)

    def test_external_pr_needs_label_or_explicit_manual_selection(self) -> None:
        self.ready()
        self.prs = [pull(association="CONTRIBUTOR")]
        self.assertIsNone(engine_pr.select(self.github, self.output))
        self.github.status.assert_not_called()
        self.prs[0]["labels"] = [{"name": "alpha-benchmark"}]
        self.assertEqual(engine_pr.select(self.github, self.output).number, 1)
        self.prs[0]["labels"] = []
        self.ready({"1": "a" * 40})
        self.assertEqual(engine_pr.select(self.github, self.output, number=1).number, 1)

    def test_manual_selection_does_not_run_a_different_pr(self) -> None:
        self.ready()
        self.prs.append(pull(2, "b" * 40))
        self.assertEqual(engine_pr.select(self.github, self.output, number=2).number, 2)
        with self.assertRaisesRegex(ValueError, "#3 was not found"):
            engine_pr.select(self.github, self.output, number=3)

    def test_credentialed_or_hosted_system_cannot_start_a_pr_worker(self) -> None:
        for manifest in ({"hosted": "yes", "credentials": []}, {"hosted": "no", "credentials": ["SERVICE_KEY"]}):
            with self.subTest(manifest=manifest):
                self.ready()
                self.manifest = manifest
                self.assertIsNone(engine_pr.select(self.github, self.output))
                self.assertEqual(self.github.status.call_args.args[1], "error")
                self.assertFalse(engine_pr.PENDING.exists())
                self.assertFalse(self.output.exists())

    def test_api_failure_leaves_head_eligible_for_retry(self) -> None:
        self.ready()

        def unavailable(path: str, **kwargs: object) -> dict | list:
            if path.startswith("contents/"):
                raise RuntimeError("GitHub unavailable")
            return self.api(path, **kwargs)

        self.github.api.side_effect = unavailable
        with self.assertRaisesRegex(RuntimeError, "GitHub unavailable"):
            engine_pr.select(self.github, self.output)
        self.assertEqual(json.loads(engine_pr.STATE.read_text()), {})
        self.github.status.assert_not_called()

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
        self.ready()
        engine_pr.select(self.github, self.output)
        for outcome in ("failure", "cancelled", "skipped", "success"):
            with self.subTest(outcome=outcome):
                engine_pr.finish(self.github, outcome)
                expected = "success" if outcome == "success" else "failure"
                self.assertEqual(self.github.status.call_args.args[:2], ("a" * 40, expected))
        self.assertEqual(json.loads(engine_pr.STATE.read_text()), {"1": "a" * 40})


if __name__ == "__main__":
    unittest.main()
