"""The site assembler: phase selection, the publication manifest and the isolated
generated directories. Run with python -m unittest leaderboard.test_site."""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from leaderboard import aws_worker, build_macro, runtime, site, verbs
from leaderboard.connector import connector_names, load_system
from leaderboard.test_macro import CAMPAIGN, SOURCE, attempt_payload, campaign_record, evidence_summary, good_evidence, outcome
from leaderboard.validation import BOARD
from leaderboard.validate_macro import SCENARIOS
from microbench.verbs.grid import BASE, VERBS, points_for_run

FULL = {**CAMPAIGN, "preset": "full", "id": "0000f0ff", "started": "2026-10-11T10:00:00+00:00"}


class Phase(unittest.TestCase):
    def test_default_env_cli_and_invalid(self):
        self.assertEqual(site.phase(env={}), "prod", "production is the default")
        self.assertEqual(site.phase(env={"LEADERBOARD_PHASE": "local"}), "local")
        self.assertEqual(site.phase(env={"LEADERBOARD_PHASE": "alpha"}), "alpha")
        self.assertEqual(site.phase("local", env={"LEADERBOARD_PHASE": "prod"}), "local", "the CLI wins over the environment")
        self.assertEqual(site.phase("alpha", env={"LEADERBOARD_PHASE": "local"}), "alpha", "the CLI wins over the environment")
        self.assertEqual(site.phase(None, env={"LEADERBOARD_PHASE": ""}), "prod", "an empty variable is the default")
        for bad in ("production", "dev", "LOCAL", "ALPHA", "staging"):
            with self.subTest(bad=bad), self.assertRaisesRegex(site.SiteError, "must be prod, alpha or local, not"):
                site.phase(env={"LEADERBOARD_PHASE": bad})
        with self.assertRaisesRegex(site.SiteError, "'staging'"):
            site.phase("staging")

    def test_site_metadata_never_dirties_a_run(self):
        """The generated directory, the legacy generated data files and the manifest are
        website outputs or configuration: none is in the source snapshot, so promoting
        a run cannot change its identity or comparison group."""
        outputs = ("/.site/", "/publish.json", "leaderboard/data.js", "leaderboard/macro-data.js")
        snapshot = runtime.source_snapshot(runtime.CODE_PATHS)
        self.assertFalse(any(o in f for f in snapshot["files"] for o in outputs), [f for f in snapshot["files"] if any(o in f for o in outputs)])
        self.assertFalse(any(o.strip("/") in line for line in snapshot["status"].splitlines() for o in outputs))
        self.assertTrue(any(f.endswith("leaderboard/site.py") for f in snapshot["files"]), "the assembler's code is still an input")


class Board(unittest.TestCase):
    """A scratch board with helpers for both BranchBench2 lanes."""

    def setUp(self):
        self.board = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.board)
        for name in site.PAGES["local"]:
            (self.board / name).parent.mkdir(exist_ok=True)
            (self.board / name).write_text(f"<!-- {name} -->")
        for rel in site.FONTS:
            shutil.copy(BOARD / rel, self.board / rel)
        self.site = self.board / ".site"
        self.manifest = self.board / "publish.json"
        self.publish({"verbs": [], "macro": []})
        self.day = "20261011"

    def publish(self, manifest) -> None:
        self.manifest.write_text(json.dumps(manifest))

    def payload(self, date: str = "2026-09-30", system: str = "dolt", **changes) -> dict:
        scale = changes.pop("scale", 1)
        expected = [point.id for point in points_for_run(scale)]
        hosted = load_system(system)["hosted"] == "yes"
        return {
            "suite": verbs.VERBS_SUITE,
            "run_id": "bb_0123abcd",
            "system": load_system(system)["system"],
            "scale": scale,
            "base": dict(BASE),
            "verbs": list(VERBS),
            "axes": None,
            "reps": 10,
            "warmup": 3,
            "expected_points": expected,
            "date": date,
            "started": f"{date}T12:00:00+00:00",
            "machine": "box",
            "version": "1.0.0",
            "execution_profile": "local_single_host",
            "native_only": False,
            "exit_code": 0,
            "timed_out": False,
            "outcome": {"status": "verified", "reasons": []},
            "cleanup": {"status": "verified", "detail": "clean"},
            "server": {"started_here": not hosted, "stop": "not_started" if hosted else "stopped"},
            "stats": {
                "status": "completed",
                "scale": scale,
                "reps": 10,
                "warmup": 3,
                "native_only": False,
                "points": [
                    {
                        "id": point_id,
                        "verb": point_id.split(":", 1)[0],
                        "status": "unsupported",
                        "failed": 0,
                        "unsupported": "not implemented by test connector",
                    }
                    for point_id in expected
                ],
            },
            "source": {
                "commit": "0" * 40,
                "dirty": False,
                "changed_during_run": False,
                "source_sha256": "1" * 64,
            },
            "python": "3.13.14",
            "lock_sha256": "0" * 64,
            "engine": {
                "name": "db-fork",
                "version": "0.2.0",
                "url": "https://github.com/branch-bench/BranchBench2.git",
                "commit": "2" * 40,
            },
            "environment": {"cpu": "Test CPU", "cpus": 8, "memory_bytes": 16 * 2**30},
            **changes,
        }

    def write(self, payload: dict, day_dir: str = "20260930", system: str = "dolt") -> Path:
        path = self.board / system / "verbs" / day_dir / f"{payload.get('run_id', 'bb_0123abcd')}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload))
        return path

    def write_macro(self, payload: dict, system: str = "dolt_mysql", day: str = "20261011") -> str:
        stem = f"campaign_{payload['id']}" if "id" in payload else payload["attempt_id"]
        path = self.board / system / "macro" / day / f"{stem}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(payload))
        return path.relative_to(self.board).as_posix()

    def write_campaign(self, campaign: dict, ids: str = "1", broken: dict | None = None, **record) -> str:
        """A campaign with one attempt per scenario; `broken` maps a scenario to a non-verified outcome."""
        attempts, day = {}, campaign["started"][:10].replace("-", "")
        for i, key in enumerate(campaign["scenarios"]):
            attempt_id = f"bb_{ids}000000{i}"
            attempts[key] = attempt_id
            changes = {"machine": campaign["machine"]}
            if "execution_profile" in record:
                changes["execution_profile"] = record["execution_profile"]
            if key in (broken or {}):
                changes.update({"outcome": outcome("failed", ["2 of 8 work units failed"], 3, 1.5),
                                "evidence": evidence_summary(good_evidence(run_id=attempt_id, scenario=key, elapsed_sec=3, work={"expected": 8, "succeeded": 6, "failed": 2, "skipped": 0}))})
            self.write_macro(attempt_payload(attempt_id=attempt_id, scenario=key, campaign=campaign, date=campaign["started"][:10], **changes), day=day)
        return self.write_macro(campaign_record(**campaign, attempts=attempts, **record), day=day)

    def assemble(self, phase: str) -> Path:
        return site.assemble(phase, self.board)

    @staticmethod
    def read(target: Path) -> dict:
        """Every const of both data files as JSON."""
        out = {}
        for name in ("data.js", "macro-data.js"):
            for chunk in (target / name).read_text().split(";\nconst ")[0:]:
                key, _, value = chunk.removeprefix("const ").partition(" = ")
                out[key.strip()] = json.loads(value.rstrip(";\n"))
        return out

    @staticmethod
    def files(target: Path) -> list[str]:
        return sorted(p.relative_to(target).as_posix() for p in target.rglob("*") if p.is_file())


class Local(Board):
    def test_local_carries_everything_and_prod_carries_nothing_unpublished(self):
        self.write(self.payload(execution_profile="economic_single_vm"))
        self.write(self.payload(run_id="bb_10ca1001", date="2026-10-01", machine="mac-dev", execution_profile="local_single_host"), day_dir="20261001")
        self.write_campaign(dict(CAMPAIGN), execution_profile="economic_single_vm")
        local_campaign = self.write_campaign({**CAMPAIGN, "id": "000010ca", "machine": "mac-dev", "started": "2026-10-12T10:00:00+00:00"}, "2", execution_profile="local_single_host")
        local = self.assemble("local")
        data = self.read(local)
        self.assertEqual(data["site"], {"phase": "local"})
        self.assertEqual(sorted(data["systems"]), connector_names())
        self.assertEqual([(entry["system"], "source" in entry) for entry in data["verbs"]], [("Doltgres", True), ("Doltgres", True)])
        self.assertEqual([c["preset"] for c in data["macroCampaigns"]], ["mini", "mini"], "a quick campaign is a result on the machine that ran it")
        self.assertIn("run.html", self.files(local)); self.assertIn("js/wizard.js", self.files(local)); self.assertNotIn("README.md", self.files(local), "Markdown is repository documentation, not a page")
        self.assertIn("dolt/verbs/20260930/bb_0123abcd.json", self.files(local))
        self.assertIn("dolt/verbs/20261001/bb_10ca1001.json", self.files(local))
        self.assertIn("dolt_mysql/macro/20261010/bb_10000000.json", self.files(local))
        self.assertIn(local_campaign, self.files(local))
        prod = self.assemble("prod")
        data = self.read(prod)
        self.assertEqual(data["site"], {"phase": "prod"})
        self.assertEqual((data["verbs"], data["verbsExcluded"], data["macroCampaigns"], data["macroExcluded"]), ([], [], [], []), "an empty manifest publishes nothing")
        self.assertEqual(self.files(prod), sorted(["data.js", "index.html", "macro-data.js", "styles.css", *site.SCRIPTS, *site.FONTS, *site.VENDOR_ASSETS]), "no wizard, mock, Markdown or raw record")
        self.assertEqual(sorted(p.name for p in self.site.iterdir()), ["local", "prod"], "the two phases are isolated directories")
        self.assertTrue((local / "run.html").exists(), "building prod did not touch local")
        alpha = self.assemble("alpha")
        alpha_data = self.read(alpha)
        self.assertEqual(alpha_data["site"], {"phase": "alpha"})
        self.assertEqual([(entry["system"], entry["execution_profile"]) for entry in alpha_data["verbs"]], [("Doltgres", "economic_single_vm")])
        self.assertEqual([(c["preset"], c["execution_profile"]) for c in alpha_data["macroCampaigns"]], [("mini", "economic_single_vm")], "alpha carries validated non-local mini and full campaigns without local Mac runs")
        self.assertNotIn("run.html", self.files(alpha), "alpha omits the macOS-only Terminal launcher")
        self.assertNotIn("js/wizard.js", self.files(alpha), "alpha omits the local wizard code")
        self.assertNotIn("architecture.html", self.files(alpha), "the architecture page is a local development page")
        self.assertIn("dolt/verbs/20260930/bb_0123abcd.json", self.files(alpha))
        self.assertNotIn("dolt/verbs/20261001/bb_10ca1001.json", self.files(alpha), "local_single_host verb records never enter alpha")
        self.assertIn("dolt_mysql/macro/20261010/bb_10000000.json", self.files(alpha))
        self.assertNotIn(local_campaign, self.files(alpha), "local_single_host macro campaigns never enter alpha")
        self.assertEqual(sorted(p.name for p in self.site.iterdir()), ["alpha", "local", "prod"], "all three phases are isolated directories")

    def test_branch_operation_grid_comes_from_the_pinned_engine(self):
        data = self.read(self.assemble("local"))
        expected = [
            {"verb": axis.verb, "name": axis.name, "label": axis.label, "values": list(axis.values)}
            for axis in site.verbs_lane.PAPER_AXES
        ]
        self.assertEqual(len(data["verbsGrid"]), 21)
        self.assertEqual(data["verbsGrid"], expected)
        self.assertNotIn(("delete", "live"), [(a["verb"], a["name"]) for a in data["verbsGrid"]])
        self.assertEqual(
            data["macroSuite"]["verbs"],
            ["branch", "commit", "diff", "merge", "rebase", "revert", "reset", "delete"],
        )

    def test_verbs_export_filters_non_paper_points_and_exposes_setup_storage_bytes(self):
        full = self.payload(run_id="bb_1111aaaa", date="2026-09-30")
        full["stats"]["setup"] = {"storage_bytes": 145743872}
        full["stats"]["points"].insert(0, {"id": "control", "verb": "control", "status": "ok", "failed": 0})
        path = self.write(full, day_dir="20260930")
        self.assertEqual(verbs.validate_verbs(path, self.board), [], "validate_verbs keeps accepting control and delete:live")
        entries, excluded = verbs.build_verbs(self.board)
        self.assertEqual(excluded, [])
        [entry] = entries
        self.assertEqual(entry["setup_storage_bytes"], 145743872)
        exported_ids = [pt["id"] for pt in entry["points"]]
        self.assertNotIn("control", exported_ids)
        self.assertFalse(any(pid.startswith("delete:live=") for pid in exported_ids))
        self.assertTrue(any(pid.startswith("delete:parallel=") for pid in exported_ids))
        self.assertTrue(any(pid.startswith("branch:live=") for pid in exported_ids))

        zero_setup = self.payload(run_id="bb_2222bbbb", date="2026-10-01", machine="box2")
        zero_setup["stats"]["setup"] = {"storage_bytes": 0}
        self.write(zero_setup, day_dir="20261001")
        no_setup = self.payload(run_id="bb_3333cccc", date="2026-10-02", machine="box3")
        self.write(no_setup, day_dir="20261002")
        by_run = {e["run_id"]: e for e in verbs.build_verbs(self.board)[0]}
        self.assertEqual(by_run["bb_2222bbbb"]["setup_storage_bytes"], 0)
        self.assertIsNone(by_run["bb_3333cccc"]["setup_storage_bytes"])
        self.assertIsNone(by_run["bb_1111aaaa"]["storage_scope"])

    def test_verbs_storage_scope_validation_and_export(self):
        legacy_path = self.write(self.payload(run_id="bb_10000001", date="2026-09-30", machine="box0"), day_dir="20260930")
        self.assertEqual(verbs.validate_verbs(legacy_path, self.board), [])

        for idx, scope in enumerate(("database", "server", "project"), start=1):
            rec = self.payload(run_id=f"bb_1000001{idx}", date="2026-09-30", machine=f"box-{scope}", storage_scope=scope)
            path = self.write(rec, day_dir="20260930")
            self.assertEqual(verbs.validate_verbs(path, self.board), [], scope)

        from_stats = self.payload(run_id="bb_10000020", date="2026-09-30", machine="box-stats")
        from_stats["stats"]["storage_scope"] = "server"
        stats_path = self.write(from_stats, day_dir="20260930")
        self.assertEqual(verbs.validate_verbs(stats_path, self.board), [])

        explicit_none = self.payload(run_id="bb_10000021", date="2026-09-30", machine="box-none", storage_scope=None)
        none_path = self.write(explicit_none, day_dir="20260930")
        self.assertEqual(verbs.validate_verbs(none_path, self.board), [])

        entries, excluded = verbs.build_verbs(self.board)
        self.assertEqual(excluded, [])
        by_run = {entry["run_id"]: entry for entry in entries}
        self.assertIsNone(by_run["bb_10000001"]["storage_scope"])
        self.assertEqual(by_run["bb_10000011"]["storage_scope"], "database")
        self.assertEqual(by_run["bb_10000012"]["storage_scope"], "server")
        self.assertEqual(by_run["bb_10000013"]["storage_scope"], "project")
        self.assertEqual(by_run["bb_10000020"]["storage_scope"], "server")
        self.assertIsNone(by_run["bb_10000021"]["storage_scope"])

        site_by_run = {entry["run_id"]: entry for entry in self.read(self.assemble("local"))["verbs"]}
        self.assertEqual(site_by_run["bb_10000013"]["storage_scope"], "project")
        self.assertIsNone(site_by_run["bb_10000001"]["storage_scope"])

        for idx, bad_scope in enumerate(("cluster", "", 123, True), start=1):
            bad_rec = self.payload(run_id=f"bb_2000000{idx}", date="2026-10-01", machine="box-bad", storage_scope=bad_scope)
            bad_path = self.write(bad_rec, day_dir="20261001")
            problems = verbs.validate_verbs(bad_path, self.board)
            self.assertTrue(any("storage_scope" in problem for problem in problems), (bad_scope, problems))
            bad_path.unlink()

        bad_stats = self.payload(run_id="bb_20000010", date="2026-10-01", machine="box-bad-stats")
        bad_stats["stats"]["storage_scope"] = "cluster"
        bad_stats_path = self.write(bad_stats, day_dir="20261001")
        self.assertTrue(any("stats.storage_scope" in p for p in verbs.validate_verbs(bad_stats_path, self.board)))

        mismatch = self.payload(run_id="bb_20000011", date="2026-10-01", machine="box-mismatch", storage_scope="project")
        mismatch["stats"]["storage_scope"] = "database"
        mismatch_path = self.write(mismatch, day_dir="20261001")
        self.assertTrue(any("disagrees" in p for p in verbs.validate_verbs(mismatch_path, self.board)))
        _, bad_excluded = verbs.build_verbs(self.board)
        self.assertEqual(len(bad_excluded), 2)

    def test_every_shipped_page_links_only_to_shipped_files_and_never_to_markdown(self):
        """A relative href or src on a shipped page resolves to a file of the same phase,
        and no page links a .md file, which a browser would show as text. React renders
        the launcher link only in the local phase."""
        self.write(self.payload())
        self.write_campaign(dict(CAMPAIGN))
        for phase in site.PHASES:
            target = self.assemble(phase)
            for page in sorted(target.rglob("*.html")):
                for ref in re.findall(r'\b(?:href|src)="([^"]+)"', page.read_text()):
                    if ref.startswith(("#", "http://", "https://", "data:", "mailto:")):
                        continue
                    path = ref.split("#", 1)[0].split("?", 1)[0]
                    if path == "run.html" and phase != "local":
                        continue
                    with self.subTest(phase=phase, page=page.name, ref=ref):
                        self.assertFalse(path.endswith(".md"), "a Markdown link is not a page")
                        self.assertTrue((page.parent / path).is_file(), f"{ref} is not in the {phase} output")

    def test_generated_directory_is_ignored_by_git(self):
        self.assertIn(".site/", (BOARD / ".gitignore").read_text().split())

    def test_pages_load_data_before_their_self_contained_classic_bundle(self) -> None:
        """Generated data remains separate from UI code and loads before each application."""
        index = (BOARD / "index.html").read_text()
        wizard = (BOARD / "run.html").read_text()
        self.assertEqual(site.SCRIPTS, ("js/leaderboard.js",))
        self.assertEqual(tuple(re.findall(r'<script src="([^"]+)"></script>', index)), ("data.js", "macro-data.js", *site.SCRIPTS))
        self.assertEqual(tuple(re.findall(r'<script src="([^"]+)"></script>', wizard)), ("data.js", "js/wizard.js"))
        for page in (index, wizard):
            self.assertNotIn('type="module"', page, "classic bundles keep direct-file previews working")
            self.assertNotIn("<script>", page, "application code belongs in typed source")
        self.assertIn("js/wizard.js", site.PAGES["local"])
        for phase in ("alpha", "prod"):
            self.assertNotIn("js/wizard.js", site.PAGES[phase])
            self.assertNotIn("run.html", site.PAGES[phase])

    def test_every_phase_ships_the_pinned_ui_bundle_styles_and_licenses(self):
        assets = (*site.SCRIPTS, *site.VENDOR_ASSETS)
        for asset in assets:
            shutil.copyfile(BOARD / asset, self.board / asset)
        shutil.copyfile(BOARD / "js/wizard.js", self.board / "js/wizard.js")
        for phase in site.PHASES:
            target = self.assemble(phase)
            for asset in assets:
                self.assertEqual((target / asset).read_bytes(), (BOARD / asset).read_bytes())
        self.assertIn("tom-select", (self.site / "prod" / "vendor-LICENSE.txt").read_text())
        self.assertIn("react", (self.site / "prod" / "vendor-LICENSE.txt").read_text())
        self.assertEqual((self.site / "local" / "js/wizard.js").read_bytes(), (BOARD / "js/wizard.js").read_bytes())

    def test_all_phases_bundle_the_font_and_license_without_review_assets(self) -> None:
        (self.board / "fonts" / "draft.woff2").write_bytes(b"review only")
        (self.board / "references").mkdir()
        (self.board / "references" / "paper.pdf").write_bytes(b"private draft")
        (self.board / "mock.css").write_text("/* review only */")
        for phase in site.PHASES:
            target = self.assemble(phase)
            for rel in site.FONTS:
                self.assertEqual((target / rel).read_bytes(), (BOARD / rel).read_bytes())
            self.assertEqual([rel for rel in self.files(target) if rel.startswith("fonts/")], sorted(site.FONTS))
            self.assertFalse((target / "references").exists())
            self.assertFalse((target / "mock.css").exists())

    def test_pages_name_scripts_and_styles_by_content(self):
        """A changed script or stylesheet gets a new URL, so a browser never runs a cached old file against a new page."""
        (self.board / "index.html").write_text('<link rel="stylesheet" href="styles.css"><script src="js/leaderboard.js"></script>')
        self.write(self.payload())
        first = (self.assemble("alpha") / "index.html").read_text()
        self.assertRegex(first, r'^<link rel="stylesheet" href="styles\.css\?v=[0-9a-f]{8}"><script src="js/leaderboard\.js\?v=[0-9a-f]{8}"></script>$')
        (self.board / "js" / "leaderboard.js").write_text("changed")
        second = (self.assemble("alpha") / "index.html").read_text()
        self.assertEqual(re.findall(r'styles\.css\?v=\w+', first), re.findall(r'styles\.css\?v=\w+', second))
        self.assertNotEqual(re.findall(r'leaderboard\.js\?v=\w+', first), re.findall(r'leaderboard\.js\?v=\w+', second))

    def test_output_is_only_the_canonical_generated_directory(self):
        self.write(self.payload())
        local = self.assemble("local")
        self.assertEqual(local, self.board.resolve() / ".site" / "local")
        with self.assertRaisesRegex(TypeError, "positional"):
            site.assemble("local", self.board, self.board / "elsewhere")  # no other destination can be named
        stale = local / "dolt" / "verbs" / "20200101" / "bb_00000000.json"
        stale.parent.mkdir(parents=True); stale.write_text("{}")
        self.assemble("local")
        self.assertFalse(stale.exists(), "a stale generated file never survives a rebuild")
        with self.assertRaisesRegex(site.SiteError, "unknown phase"):
            self.assemble("staging")

    def test_symlinked_site_or_target_is_refused_and_nothing_behind_it_removed(self):
        self.write(self.payload())
        elsewhere = self.board / "valuable"; (elsewhere / "prod").mkdir(parents=True)
        precious = elsewhere / "prod" / "precious.csv"; precious.write_text("KEEP_ME")
        self.site.symlink_to(elsewhere, target_is_directory=True)
        with self.assertRaisesRegex(site.SiteError, "is a symlink"):
            self.assemble("prod")
        self.assertEqual(precious.read_text(), "KEEP_ME")
        self.site.unlink(); self.site.mkdir()
        (self.site / "prod").symlink_to(elsewhere / "prod", target_is_directory=True)
        with self.assertRaisesRegex(site.SiteError, "is a symlink"):
            self.assemble("prod")
        self.assertEqual(precious.read_text(), "KEEP_ME")
        (self.site / "prod").unlink(); (self.site / "prod").write_text("not a directory")
        with self.assertRaisesRegex(site.SiteError, "not a directory"):
            self.assemble("prod")

    def test_previous_output_survives_a_failed_build(self):
        self.write(self.payload())
        official = "dolt/verbs/20260930/bb_0123abcd.json"
        self.publish({"verbs": [official], "macro": []})
        prod = self.assemble("prod")
        before = self.files(prod)
        self.assertIn(official, before)
        self.publish({"verbs": ["dolt/verbs/20260930/bb_00000000.json"], "macro": []})
        with self.assertRaisesRegex(site.SiteError, "not a regular file"):
            self.assemble("prod")
        self.assertEqual(self.files(prod), before, "the complete previous site is still there")
        self.assertEqual([p.name for p in self.site.iterdir()], ["prod"], "no staging directory is left behind")
        (self.board / "index.html").unlink()
        with self.assertRaisesRegex(site.SiteError, "index.html: not a regular file"):
            self.assemble("local")
        self.assertFalse((self.site / "local").exists())
        self.assertEqual([p.name for p in self.site.iterdir()], ["prod"])
        (self.board / "index.html").write_text("<!-- index.html -->")
        self.publish({"verbs": [official], "macro": []})
        real, injected = Path.rename, []
        def failing_swap(path, destination):
            # Fail exactly the install of the staging directory, once; the rollback rename of the backup must succeed.
            if not injected and destination == prod and path.name.startswith(".prod-") and not path.name.startswith(".old-"):
                injected.append(path)
                raise OSError("injected swap failure")
            return real(path, destination)
        with mock.patch.object(Path, "rename", failing_swap), self.assertRaisesRegex(OSError, "injected"):
            self.assemble("prod")
        self.assertEqual(len(injected), 1, "the injected failure hit the staging install, not the rollback")
        self.assertEqual(self.files(prod), before, "a failed installation puts the previous site back at its path")
        self.assertEqual([p.name for p in self.site.iterdir()], ["prod"], "no staging or backup directory is left behind")

    def test_pages_and_raw_files_must_be_regular_files(self):
        secret = self.board.parent / "secret.env"; secret.write_text("PRIVATE"); self.addCleanup(secret.unlink)
        (self.board / "index.html").unlink(); (self.board / "index.html").symlink_to(secret)
        with self.assertRaisesRegex(site.SiteError, "index.html is a symlink"):
            self.assemble("prod")
        (self.board / "index.html").unlink(); (self.board / "index.html").write_text("<!-- index.html -->")
        real = self.write(self.payload())
        link = self.board / "dolt" / "verbs" / "20261001" / "bb_11111111.json"; link.parent.mkdir(); link.symlink_to(real)
        with self.assertRaisesRegex(site.SiteError, "bb_11111111.json is a symlink"):
            self.assemble("local")
        link.unlink(); link.parent.rmdir()
        campaign = dict(FULL)
        rel = self.write_campaign(campaign)
        attempt = self.board / "dolt_mysql" / "macro" / self.day / "bb_10000000.json"
        alias = self.board / "dolt_mysql" / "macro" / "20261012" / "bb_10000000.json"; alias.parent.mkdir()
        alias.symlink_to(attempt)  # resolves to the valid file, so the builder sees it as a second, conflicting attempt
        self.publish({"verbs": [], "macro": [rel]})
        with self.assertRaisesRegex(site.SiteError, "2 attempts in one campaign"):
            self.assemble("prod")
        self.assertFalse((self.site / "prod").exists(), "nothing is published when a selected campaign's file is a symlink")
        local = self.assemble("local")
        self.assertIn("2 attempts in one campaign", self.read(local)["macroExcluded"][0]["reason"])
        self.assertNotIn("dolt_mysql/macro/20261012/bb_10000000.json", self.files(local), "a file behind a symlink is never copied")


class Manifest(Board):
    def test_shape_and_path_syntax(self):
        for bad in ("[]", "{}", '{"verbs": [], "macro": [], "extra": []}', '{"verbs": {}, "macro": []}', '{"verbs": [1], "macro": []}', "not json"):
            with self.subTest(bad=bad):
                self.manifest.write_text(bad)
                with self.assertRaises(site.SiteError):
                    self.assemble("prod")
        self.manifest.unlink()
        with self.assertRaisesRegex(site.SiteError, "publish.json: not a regular file"):
            self.assemble("prod")
        aside = self.board.parent / "selected.json"; aside.write_text('{"verbs": [], "macro": []}'); self.addCleanup(aside.unlink)
        self.manifest.symlink_to(aside)
        with self.assertRaisesRegex(site.SiteError, "publish.json is a symlink"):
            self.assemble("prod")
        self.manifest.unlink(); self.publish({"verbs": [], "macro": []})
        for kind, bad in (("verbs", "../publish.json"), ("verbs", "/etc/passwd"), ("verbs", "dolt/verbs/20260930/../../../x.json"),
                          ("verbs", "dolt/macro/20261010/campaign_0000f0ff.json"), ("verbs", "mock/neon.json"), ("verbs", "dolt/verbs/20260930/bb_00000000.txt"),
                          ("macro", "dolt_mysql/macro/20261011/bb_10000000.json"), ("macro", "dolt_mysql/verbs/20260930/bb_00000000.json"),
                          ("macro", "dolt_mysql\\macro\\20261011\\campaign_0000f0ff.json"), ("macro", "Dolt/macro/20261011/campaign_0000f0ff.json")):
            with self.subTest(kind=kind, bad=bad):
                self.publish({"verbs": [], "macro": [], kind: [bad]})
                with self.assertRaisesRegex(site.SiteError, "is not a relative"):
                    self.assemble("prod")
        duplicate = "dolt/verbs/20260930/bb_0123abcd.json"
        self.publish({"verbs": [duplicate, duplicate], "macro": []})
        with self.assertRaisesRegex(site.SiteError, "twice"):
            self.assemble("prod")

    def test_entries_must_be_regular_files_under_the_board(self):
        rel = "dolt/verbs/20260930/bb_0123abcd.json"
        self.publish({"verbs": [rel], "macro": []})
        with self.assertRaisesRegex(site.SiteError, "not a regular file"):
            self.assemble("prod")
        outside = Path(tempfile.mkdtemp()); self.addCleanup(shutil.rmtree, outside)
        (outside / "bb_0123abcd.json").write_text(json.dumps(self.payload()))
        target = self.board / rel; target.parent.mkdir(parents=True)
        target.symlink_to(outside / "bb_0123abcd.json")
        with self.assertRaisesRegex(site.SiteError, "bb_0123abcd.json is a symlink"):
            self.assemble("prod")
        target.unlink(); target.parent.rmdir()
        (self.board / "dolt" / "verbs" / "20260930").symlink_to(outside, target_is_directory=True)
        with self.assertRaisesRegex(site.SiteError, "20260930 is a symlink"):
            self.assemble("prod")

    def test_paper_microbenchmark_selection_competes_only_among_selected_records(self):
        """An unpublished newer run never supersedes the selected official record."""
        official = "dolt/verbs/20260930/bb_0123abcd.json"
        self.write(self.payload())
        self.publish({"verbs": [official], "macro": []})
        data = self.read(self.assemble("prod"))
        self.assertEqual([entry["source"] for entry in data["verbs"]], [official])
        self.assertEqual(self.files(self.site / "prod"), sorted(["data.js", official, "index.html", "macro-data.js", "styles.css", *site.SCRIPTS, *site.FONTS, *site.VENDOR_ASSETS]))
        newer = self.payload(date="2026-10-01", run_id="bb_11111111")
        self.write(newer, day_dir="20261001")
        data = self.read(self.assemble("prod"))
        self.assertEqual([entry["source"] for entry in data["verbs"]], [official])
        newer_rel = "dolt/verbs/20261001/bb_11111111.json"
        self.assertNotIn(newer_rel, self.files(self.site / "prod"))
        self.assertEqual([entry["source"] for entry in verbs.build_verbs(self.board)[0]], [newer_rel])
        self.publish({"verbs": [official, newer_rel], "macro": []})
        data = self.read(self.assemble("prod"))
        self.assertEqual([entry["source"] for entry in data["verbs"]], [newer_rel])
        invalid = self.payload(date="2026-10-02", run_id="bb_22222222", source={**self.payload()["source"], "dirty": True})
        invalid_path = self.write(invalid, day_dir="20261002")
        invalid_rel = invalid_path.relative_to(self.board).as_posix()
        self.publish({"verbs": [invalid_rel], "macro": []})
        with self.assertRaisesRegex(site.SiteError, "source provenance must be clean.*never published"):
            self.assemble("prod")

    def test_paper_microbenchmark_source_filter_is_opt_in(self):
        self.write(self.payload())
        self.write(self.payload(date="2026-10-01", run_id="bb_11111111"), day_dir="20261001")
        entries, excluded = verbs.build_verbs(self.board)
        self.assertEqual(([entry["source"] for entry in entries], excluded), (["dolt/verbs/20261001/bb_11111111.json"], []))
        entries, excluded = verbs.build_verbs(self.board, sources={"dolt/verbs/20260930/bb_0123abcd.json"})
        self.assertEqual(([entry["source"] for entry in entries], excluded), (["dolt/verbs/20260930/bb_0123abcd.json"], []))

    def test_macro_rejects_development_campaigns(self):
        mini = self.write_campaign(dict(CAMPAIGN))
        self.publish({"verbs": [], "macro": [mini]})
        with self.assertRaisesRegex(site.SiteError, "a mini campaign stays on the machine that ran it"):
            self.assemble("prod")
        dirty = {**FULL, "id": "0000d1ff", "started": "2026-10-12T10:00:00+00:00"}
        rel = self.write_campaign(dirty, "2", source={**SOURCE, "dirty": True})
        self.publish({"verbs": [], "macro": [rel]})
        with self.assertRaisesRegex(site.SiteError, "run from uncommitted sources; a campaign that fails validation is never published"):
            self.assemble("prod")
        broken = self.write_macro({"id": "0000bad0", "record": "campaign"}, day="20261013")
        self.publish({"verbs": [], "macro": [broken]})
        with self.assertRaisesRegex(site.SiteError, "invalid campaign record"):
            self.assemble("prod")
        self.publish({"verbs": [], "macro": ["dolt_mysql/macro/20261014/campaign_00000000.json"]})
        with self.assertRaisesRegex(site.SiteError, "not a regular file"):
            self.assemble("prod")
        self.assertFalse((self.site / "prod").exists(), "nothing was published")

    def test_published_campaign_keeps_failed_workflows_and_a_campaign_failing_validation_is_refused(self):
        """A failed workflow is a result and is published as one; a campaign whose record fails
        validation (an abort, a duplicate attempt, an invalid named attempt) is never published."""
        campaign = dict(FULL)
        rel = self.write_campaign(campaign, broken={"ops_agent": True})
        day = "20261011"
        record = json.loads((self.board / rel).read_text())
        self.publish({"verbs": [], "macro": [rel]})
        data = self.read(self.assemble("prod"))
        [c] = data["macroCampaigns"]
        self.assertEqual(c["preset"], "full")
        self.assertEqual(c["attempts"]["ops_agent"]["outcome"]["status"], "failed", "a failed attempt is published as failed")
        self.assertEqual(c["attempts"]["ops_agent"]["outcome"]["completion_sec"], None)
        self.assertEqual(data["macroExcluded"], [])
        files = self.files(self.site / "prod")
        self.assertIn(rel, files)
        self.assertIn(f"dolt_mysql/macro/{day}/{record['attempts']['ops_agent']}.json", files)
        # An unpublished campaign of the same system stays out of production; development shows the newest first.
        other = self.write_campaign({**FULL, "id": "0000aaaa", "started": "2026-10-12T10:00:00+00:00"}, "3")
        data = self.read(self.assemble("prod"))
        self.assertEqual([c["campaign_id"] for c in data["macroCampaigns"]], ["0000f0ff"])
        self.assertNotIn(other, self.files(self.site / "prod"))
        self.assertEqual(self.read(self.assemble("local"))["macroCampaigns"][0]["campaign_id"], "0000aaaa")
        # Each validation failure alone refuses the publication and names its reason.
        (self.board / "dolt_mysql" / "macro" / day / f"{record['attempts']['data_agent']}.json").write_text('{"password": "hunter2"}')
        with self.assertRaisesRegex(site.SiteError, "evidence missing or unreadable: S6 Data agent"):
            self.assemble("prod")
        self.write_macro(attempt_payload(attempt_id="bb_1000ffff", scenario="multi_agent", campaign=campaign, date="2026-10-11"), day=day)
        with self.assertRaisesRegex(site.SiteError, "2 attempts in one campaign"):
            self.assemble("prod")
        self.write_macro(campaign_record(**campaign, attempts=record["attempts"], aborted="stopped after S6 Data agent: cleanup failed"), day=day)
        with self.assertRaisesRegex(site.SiteError, "campaign aborted"):
            self.assemble("prod")
        self.assertFalse(any(b"hunter2" in (self.site / "prod" / f).read_bytes() for f in self.files(self.site / "prod")), "a refused build leaves the previous site")

    def test_only_selected_campaign_records_are_heads(self):
        """An unselected record of the same campaign at another date neither blocks nor
        replaces the selected head; its attempts are still ingested; selecting a
        campaign twice fails clearly."""
        campaign = dict(FULL)
        rel = self.write_campaign(campaign, broken={"ops_agent": True})
        self.publish({"verbs": [], "macro": [rel]})
        [c] = self.read(self.assemble("prod"))["macroCampaigns"]
        self.assertEqual(c["attempts"]["ops_agent"]["outcome"]["status"], "failed")
        twin = self.write_macro(json.loads((self.board / rel).read_text()), day="20261012")  # identical head, unselected
        [c] = self.read(self.assemble("prod"))["macroCampaigns"]
        self.assertEqual((c["source"], sorted(c["attempts"])), (rel, sorted(SCENARIOS)), "the selected head is published with every attempt")
        self.assertNotIn(twin, self.files(self.site / "prod"))
        self.publish({"verbs": [], "macro": [rel, twin]})
        with self.assertRaisesRegex(site.SiteError, "selected more than once|also selected at"):
            self.assemble("prod")
        self.assertEqual(len(self.read(self.assemble("local"))["macroCampaigns"]), 1, "the newest measured record of a campaign still wins")
        self.publish({"verbs": [], "macro": [rel]})
        self.write_macro(attempt_payload(attempt_id="bb_1000ffff", scenario="rl_env", campaign=campaign, date="2026-10-11"), day=self.day)
        with self.assertRaisesRegex(site.SiteError, "2 attempts in one campaign"):
            self.assemble("prod")  # every attempt file is still ingested, so a conflict is still a conflict

    def test_macro_source_filter_is_opt_in(self):
        campaign = dict(FULL)
        rel = self.write_campaign(campaign)
        twin = self.write_macro(json.loads((self.board / rel).read_text()), day="20261012")
        campaigns, excluded = build_macro.build(self.board)
        self.assertEqual(([c["source"] for c in campaigns], excluded), ([twin], []), "by default the newest record of a campaign is its head")
        campaigns, excluded = build_macro.build(self.board, sources={rel})
        self.assertEqual(([c["source"] for c in campaigns], excluded), ([rel], []))
        campaigns, excluded = build_macro.build(self.board, sources={rel, twin})
        self.assertEqual(campaigns, [])
        self.assertTrue({rel, twin} <= {x["source"] for x in excluded}, "both selected heads are reported, and their attempt is then an orphan")
        self.assertTrue(all("selected" in x["reason"] for x in excluded if x["source"] in (rel, twin)))

    def test_changed_during_run_is_never_published(self):
        rel = self.write_campaign(dict(FULL), source={**SOURCE, "changed_during_run": True})
        self.publish({"verbs": [], "macro": [rel]})
        with self.assertRaisesRegex(site.SiteError, "sources changed during the run"):
            self.assemble("prod")

    def test_mixed_paper_microbenchmark_or_macro_provenance_is_rejected(self):
        first = self.payload(system="dolt")
        self.write(first, system="dolt")
        paths = ["dolt/verbs/20260930/bb_0123abcd.json", "dolt_mysql/verbs/20260930/bb_0123abcd.json"]
        for field, value in (("commit", "f" * 40), ("lock_sha256", "e" * 64), ("python", "3.12.0")):
            with self.subTest(field=field):
                changes = {field: value}
                if field == "commit":
                    changes = {"source": {**first["source"], "commit": value}}
                self.write(self.payload(system="dolt_mysql", **changes), system="dolt_mysql")
                self.publish({"verbs": paths, "macro": []})
                with self.assertRaisesRegex(site.SiteError, f"mix different {field}"):
                    self.assemble("prod")
        self.write(self.payload(system="dolt_mysql", machine="other"), system="dolt_mysql")
        self.publish({"verbs": paths, "macro": []})
        with self.assertRaisesRegex(site.SiteError, "mix different machine labels"):
            self.assemble("prod")
        c1 = self.write_campaign(dict(FULL), "1")
        c2_meta = {**FULL, "id": "0000f0fe"}
        c2_attempts = {}
        for i, key in enumerate(c2_meta["scenarios"]):
            aid = f"bb_2000000{i}"
            c2_attempts[key] = aid
            self.write_macro(attempt_payload(attempt_id=aid, scenario=key, campaign=c2_meta, date="2026-10-11", python="3.12.0"), day="20261011")
        c2 = self.write_macro(campaign_record(**c2_meta, attempts=c2_attempts, python="3.12.0"), day="20261011")
        self.publish({"verbs": [], "macro": [c1, c2]})
        with self.assertRaisesRegex(site.SiteError, "mix different comparison groups"):
            self.assemble("prod")

    def test_both_macro_modes_are_published_as_two_comparison_groups_of_one_release(self):
        simulated = self.write_campaign(dict(FULL), "1")
        native_meta = {**FULL, "id": "0000f0fd", "native_only": True, "started": "2026-10-11T12:00:00+00:00"}
        # The fixture attempts carry Dolt's identity; a native-only campaign of the same system is the usual release.
        attempts, day = {}, "20261011"
        for i, key in enumerate(native_meta["scenarios"]):
            attempts[key] = f"bb_3000000{i}"
            evidence = evidence_summary(good_evidence(run_id=attempts[key], scenario=key, native_only=True))
            self.write_macro(attempt_payload(attempt_id=attempts[key], scenario=key, campaign=native_meta, evidence=evidence,
                                             date="2026-10-11"), day=day)
        native = self.write_macro(campaign_record(**native_meta, attempts=attempts), day=day)
        self.publish({"verbs": [], "macro": [simulated, native]})
        campaigns = self.read(self.assemble("prod"))["macroCampaigns"]
        self.assertEqual(sorted((c["campaign_id"], c["native_only"]) for c in campaigns), [("0000f0fd", True), ("0000f0ff", False)])
        self.assertEqual(len({c["group"] for c in campaigns}), 2, "each mode is its own comparison group")
        for rel in (simulated, native):
            self.assertTrue((self.site / "prod" / rel).is_file(), "both modes link their raw campaign records")

        # Two native-only groups, or a mode measured on another machine or revision, are not one release.
        other_meta = {**native_meta, "id": "0000f0fc", "machine": "other-box"}
        other_attempts = {}
        for i, key in enumerate(other_meta["scenarios"]):
            other_attempts[key] = f"bb_4000000{i}"
            evidence = evidence_summary(good_evidence(run_id=other_attempts[key], scenario=key, native_only=True))
            self.write_macro(attempt_payload(attempt_id=other_attempts[key], scenario=key, campaign=other_meta, evidence=evidence,
                                             date="2026-10-11", machine="other-box"), day=day)
        other = self.write_macro(campaign_record(**other_meta, attempts=other_attempts), day=day)
        self.publish({"verbs": [], "macro": [simulated, other]})
        with self.assertRaisesRegex(site.SiteError, "mix different machine values; both modes of an official release"):
            self.assemble("prod")
        self.publish({"verbs": [], "macro": [simulated, native, other]})
        with self.assertRaisesRegex(site.SiteError, "official macro campaigns of one mode must share one comparison group"):
            self.assemble("prod")
        # One machine label on other hardware is not the same host.
        bigger = {"cpu": "Test CPU", "cpus": 64, "memory_bytes": 256 * 2**30}
        relabeled_meta = {**native_meta, "id": "0000f0fb"}
        relabeled_attempts = {}
        for i, key in enumerate(relabeled_meta["scenarios"]):
            relabeled_attempts[key] = f"bb_5000000{i}"
            evidence = evidence_summary(good_evidence(run_id=relabeled_attempts[key], scenario=key, native_only=True))
            self.write_macro(attempt_payload(attempt_id=relabeled_attempts[key], scenario=key, campaign=relabeled_meta,
                                             evidence=evidence, date="2026-10-11", environment=bigger), day=day)
        relabeled = self.write_macro(campaign_record(**relabeled_meta, attempts=relabeled_attempts, environment=bigger), day=day)
        self.publish({"verbs": [], "macro": [simulated, relabeled]})
        with self.assertRaisesRegex(site.SiteError, "mix different hardware under one machine label"):
            self.assemble("prod")

    def test_macro_campaigns_export_engine_and_reject_mixed_engine_commits(self):
        simulated = self.write_campaign(dict(FULL), "1")
        recorded_engine = json.loads((self.board / simulated).read_text())["engine"]

        built, excluded = build_macro.build(self.board)
        self.assertEqual(excluded, [])
        self.assertEqual(built[0]["engine"], recorded_engine)
        self.assertEqual(built[0]["engine_commit"], recorded_engine["commit"])

        self.publish({"verbs": [], "macro": [simulated]})
        [published] = self.read(self.assemble("prod"))["macroCampaigns"]
        self.assertEqual(published["engine"], recorded_engine)
        self.assertEqual(published["engine_commit"], recorded_engine["commit"])

        alt_engine = {**recorded_engine, "commit": "e" * 40}
        native_meta = {**FULL, "id": "0000f0fa", "native_only": True, "started": "2026-10-11T12:00:00+00:00"}
        native_attempts = {}
        for i, key in enumerate(native_meta["scenarios"]):
            native_attempts[key] = f"bb_6000000{i}"
            evidence = evidence_summary(good_evidence(run_id=native_attempts[key], scenario=key, native_only=True))
            self.write_macro(
                attempt_payload(
                    attempt_id=native_attempts[key], scenario=key, campaign=native_meta,
                    evidence=evidence, date="2026-10-11", engine=alt_engine,
                ),
                day="20261011",
            )
        native_other_engine = self.write_macro(
            campaign_record(**native_meta, attempts=native_attempts, engine=alt_engine),
            day="20261011",
        )
        self.publish({"verbs": [], "macro": [simulated, native_other_engine]})
        with self.assertRaisesRegex(site.SiteError, "mix different engine_commit values"):
            self.assemble("prod")

        same_mode_meta = {**FULL, "id": "0000f0f9", "started": "2026-10-11T13:00:00+00:00"}
        same_mode_attempts = {}
        for i, key in enumerate(same_mode_meta["scenarios"]):
            same_mode_attempts[key] = f"bb_7000000{i}"
            self.write_macro(
                attempt_payload(
                    attempt_id=same_mode_attempts[key], scenario=key, campaign=same_mode_meta,
                    date="2026-10-11", engine=alt_engine,
                ),
                day="20261011",
            )
        same_mode_other_engine = self.write_macro(
            campaign_record(**same_mode_meta, attempts=same_mode_attempts, engine=alt_engine),
            day="20261011",
        )
        all_built, all_excluded = build_macro.build(self.board)
        self.assertEqual(all_excluded, [])
        by_id = {c["campaign_id"]: c for c in all_built}
        self.assertNotEqual(by_id[FULL["id"]]["group"], by_id[same_mode_meta["id"]]["group"])
        self.publish({"verbs": [], "macro": [simulated, same_mode_other_engine]})
        with self.assertRaisesRegex(site.SiteError, "mix different comparison groups"):
            self.assemble("prod")

    def test_macro_build_omits_setup_sec_from_public_projection_without_altering_disk_records(self):
        rel = self.write_campaign(dict(FULL), "1")
        attempt_path = self.board / "dolt_mysql" / "macro" / "20261011" / "bb_10000000.json"
        raw_attempt = json.loads(attempt_path.read_text())
        self.assertIn("setup_sec", raw_attempt["outcome"])
        self.assertIn("setup_sec", raw_attempt["evidence"]["setup"])

        [campaign], excluded = build_macro.build(self.board)
        self.assertEqual(excluded, [])
        for attempt in campaign["attempts"].values():
            self.assertNotIn("setup_sec", attempt["outcome"])
            self.assertNotIn("setup_sec", attempt["evidence"])
            self.assertNotIn("setup_sec", attempt["evidence"]["setup"])
        missing = build_macro.missing_attempt("bb_deadbeef", "missing", None)
        self.assertNotIn("setup_sec", missing["outcome"])

        self.publish({"verbs": [], "macro": [rel]})
        prod_data = self.read(self.assemble("prod"))
        self.assertNotIn('"setup_sec"', json.dumps(prod_data["macroCampaigns"]))
        # Disk attempt file stays intact and still validates.
        from leaderboard.validate_macro import validate
        self.assertEqual(validate(attempt_path, self.board), [])
        self.assertIn("setup_sec", json.loads(attempt_path.read_text())["outcome"])

    def test_excluded_and_credential_rejected_raw_files_are_never_published(self):
        valid_verb = self.write(self.payload(execution_profile="economic_single_vm")).relative_to(self.board).as_posix()
        local_verb = self.write(
            self.payload(run_id="bb_10ca1002", date="2026-10-03", machine="mac-dev", execution_profile="local_single_host"),
            day_dir="20261003",
        ).relative_to(self.board).as_posix()
        bad_verb_secret = self.write(
            self.payload(run_id="bb_22222222", date="2026-10-01", version="postgresql://u:hunter2@h/db"),
            day_dir="20261001",
        ).relative_to(self.board).as_posix()
        bad_verb_plain = self.write(
            self.payload(run_id="bb_33333333", date="2026-10-02", exit_code=1),
            day_dir="20261002",
        ).relative_to(self.board).as_posix()

        valid_campaign = self.write_campaign(dict(FULL), "1", execution_profile="economic_single_vm")
        bad_macro_cred = self.write_macro(
            {"attempt_id": "bb_44444444", "password": "secret-macro-password"},
            day="20261012",
        )
        bad_macro_plain = "dolt_mysql/macro/20261012/bb_55555555.json"
        (self.board / bad_macro_plain).write_text("{not json")

        archive_dir = self.board / "archive" / "macro" / "macro_20261110" / "dolt_mysql"
        archive_dir.mkdir(parents=True, exist_ok=True)
        bad_archive_cred = "archive/macro/macro_20261110/dolt_mysql/macro_cred_e2e_stats.json"
        (self.board / bad_archive_cred).write_text(json.dumps({
            "run_id": "macro_cred", "backend": "DOLT_MYSQL", "scenario": "ops_agent", "status": "completed",
            "elapsed_sec": 1.0, "unsupported_ops": [],
            "invariants": {"checked": 1, "passed": 1, "failed": 0, "not_applicable": 0, "results": []},
            "api_key": "super-secret-archive-key",
        }))
        bad_archive_plain = "archive/macro/macro_20261110/dolt_mysql/macro_broken_e2e_stats.json"
        (self.board / bad_archive_plain).write_text("{not json")

        alpha = self.assemble("alpha")
        alpha_files = self.files(alpha)
        self.assertIn(valid_verb, alpha_files)
        self.assertNotIn(local_verb, alpha_files)
        self.assertIn(valid_campaign, alpha_files)
        for excluded_rel in (bad_verb_secret, bad_verb_plain, bad_macro_cred, bad_macro_plain, bad_archive_cred, bad_archive_plain):
            self.assertNotIn(excluded_rel, alpha_files, f"alpha must not copy excluded file {excluded_rel}")
        for f in alpha_files:
            raw_bytes = (alpha / f).read_bytes()
            self.assertNotIn(b"hunter2", raw_bytes)
            self.assertNotIn(b"secret-macro-password", raw_bytes)
            self.assertNotIn(b"super-secret-archive-key", raw_bytes)

        local = self.assemble("local")
        local_files = self.files(local)
        self.assertIn(valid_verb, local_files)
        self.assertIn(local_verb, local_files)
        self.assertIn(valid_campaign, local_files)
        self.assertIn(bad_verb_plain, local_files)
        self.assertIn(bad_macro_plain, local_files)
        self.assertIn(bad_archive_plain, local_files)
        for sensitive_rel in (bad_verb_secret, bad_macro_cred, bad_archive_cred):
            self.assertNotIn(sensitive_rel, local_files, f"local must not copy credential/secret file {sensitive_rel}")
        for f in local_files:
            raw_bytes = (local / f).read_bytes()
            self.assertNotIn(b"hunter2", raw_bytes)
            self.assertNotIn(b"secret-macro-password", raw_bytes)
            self.assertNotIn(b"super-secret-archive-key", raw_bytes)

    def test_a_release_is_rehearsed_from_another_board_with_its_own_manifest(self):
        import contextlib
        import io
        official = BOARD / "publish.json"
        before = official.read_bytes()
        rel = self.write(self.payload()).relative_to(self.board).as_posix()
        self.publish({"verbs": [rel], "macro": []})
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            self.assertEqual(site.main(["--phase", "prod", "--board", str(self.board)]), 0)
        self.assertIn(f"{self.site / 'prod'}: prod site, 1 paper microbenchmark records, 0 campaigns", printed.getvalue())
        self.assertTrue((self.site / "prod" / rel).is_file())
        self.assertEqual(official.read_bytes(), before, "the official manifest is not read into or changed by the rehearsal")


class Cli(unittest.TestCase):
    def test_invalid_phase_fails_with_an_actionable_message(self):
        import subprocess, sys
        env = {**os.environ, "LEADERBOARD_PHASE": "staging"}
        process = subprocess.run([sys.executable, "-m", "leaderboard.site"], capture_output=True, text=True, env=env, cwd=BOARD.parent)
        self.assertEqual(process.returncode, 2)
        self.assertIn("must be prod, alpha or local, not 'staging'", process.stderr)
        process = subprocess.run([sys.executable, "-m", "leaderboard.site", "--phase", "dev"], capture_output=True, text=True, cwd=BOARD.parent)
        self.assertEqual(process.returncode, 2)
        self.assertIn("invalid choice", process.stderr)


class WorkerResume(Board):
    """A retried batch keeps the campaigns that finished and runs only what is missing."""

    PROFILE = aws_worker.WORKER_PROFILE

    def worker_campaign(self, campaign: dict = FULL, *, next_day: bool = False, attempt: dict | None = None, **record) -> str:
        """A campaign as the worker writes it. ``attempt`` changes its S5 attempt; ``next_day``
        puts the attempts of the later workflows into the next day's folder."""
        attempts, day = {}, campaign["started"][:10].replace("-", "")
        for i, key in enumerate(campaign["scenarios"]):
            attempts[key] = f"bb_1000000{i}"
            changes = dict(attempt or {}) if key == "ops_agent" else {}
            late = next_day and i >= 3
            self.write_macro(attempt_payload(attempt_id=attempts[key], scenario=key, campaign=campaign,
                                             date="2026-10-12" if late else campaign["started"][:10],
                                             execution_profile=self.PROFILE, **changes), day="20261012" if late else day)
        return self.write_macro(campaign_record(**{**campaign, "attempts": attempts, "execution_profile": self.PROFILE, **record}),
                                day=day)

    def batch(self, **selection) -> list[list[str]]:
        commands: list[list[str]] = []

        def record_command(cmd, remaining, env):
            commands.append(cmd)
            return 1, False, False  # the fake runner writes no record

        with mock.patch.object(aws_worker, "source_commit", return_value=SOURCE["commit"]):
            aws_worker.run_batch(machine="box", preset="full", lane="macro", systems_arg="dolt_mysql", resume=True,
                                 board=self.board, runs_dir=self.board / ".runs", step_runner=record_command,
                                 port_checker=lambda _: False, sys_platform="Darwin", **selection)
        return commands

    def test_a_finished_campaign_is_kept_and_only_the_missing_mode_runs(self):
        failed = {"outcome": outcome("failed", ["2 of 8 work units failed"], 3, 1.5),
                  "evidence": evidence_summary(good_evidence(run_id="bb_10000004", scenario="ops_agent", elapsed_sec=3,
                                                             work={"expected": 8, "succeeded": 6, "failed": 2, "skipped": 0}))}
        source = self.worker_campaign(attempt=failed)
        kept = (self.board / source).read_bytes()
        commands = self.batch(macro_mode="both")
        self.assertEqual(["--native-only" in cmd for cmd in commands], [True],
                         "the finished simulation campaign is not repeated, although one workflow failed")
        self.assertEqual((self.board / source).read_bytes(), kept)
        self.assertEqual([c["campaign_id"] for c in build_macro.build(self.board)[0]], [FULL["id"]],
                         "the kept campaign is still a result after the retry")

    def test_a_campaign_that_ran_past_midnight_is_complete(self):
        self.worker_campaign(next_day=True)
        self.assertEqual(self.batch(), [], "the attempts in the next day's folder belong to the finished campaign")

    def test_a_campaign_the_board_rejects_or_that_differs_runs_again(self):
        unread = {"outcome": outcome("unverified", ["the child left no readable result (exit code 1)"], None, None), "evidence": None}
        unclean = {"cleanup": {"status": "failed", "detail": "bb_10000004 still exists after delete; journal kept for recovery"}}
        cases = {
            "aborted": dict(aborted="interrupted"),
            "unfinished": dict(finished=None),
            "server not stopped": dict(server={"started_here": True, "stop": "failed"}),
            "uncommitted sources": dict(source={**SOURCE, "dirty": True}),
            "sources changed during the run": dict(source={**SOURCE, "changed_during_run": True}),
            "an attempt without readable evidence": dict(attempt=unread),
            "an attempt whose database was not cleaned up": dict(attempt=unclean),
            "another preset": dict(campaign={**FULL, "preset": "mini"}),
            "another machine": dict(campaign={**FULL, "machine": "other-box"}),
            "another execution profile": dict(execution_profile="local_single_host"),
        }
        for name, case in cases.items():
            with self.subTest(name):
                shutil.rmtree(self.board / "dolt_mysql", ignore_errors=True)
                self.worker_campaign(case.pop("campaign", FULL), **case)
                self.assertEqual(len(self.batch()), 1)
        with self.subTest("no attempt files"):
            shutil.rmtree(self.board / "dolt_mysql")
            self.worker_campaign()
            self.assertEqual(self.batch(), [], "the same campaign with its attempts is complete")
            for attempt in (self.board / "dolt_mysql" / "macro").rglob("bb_*.json"):
                attempt.unlink()
            self.assertEqual(len(self.batch()), 1)


class AwsRunnerLifecycle(Board):
    """Verify the collapsible DAPLab AWS worker lifecycle."""

    def setUp(self):
        super().setUp()
        from leaderboard import aws_runner
        self.aws_runner = aws_runner
        self.identity = aws_runner.DaplabIdentity(
            "ai-forking",
            "ik2619",
            "123456789012",
        )
        self.runs = self.board / ".runs"
        self.calls: list[list[str]] = []
        self.cloud = {
            "account_id": "123456789012",
            "instances": [],
            "volumes": [],
            "sgs": [],
            "rules": [],
            "keys": [],
            "buckets": set(),
            "bucket_objects": {},
        }

    @staticmethod
    def _tag_spec(tokens: list[str], resource_type: str) -> list[dict[str, str]]:
        prefix = f"ResourceType={resource_type},"
        spec = next((token for token in tokens if token.startswith(prefix)), "")
        return [
            {"Key": key, "Value": value}
            for key, value in re.findall(r"\{Key=([^,{}]+),Value=([^{}]*)\}", spec)
        ]

    @staticmethod
    def _filtered(items: list[dict], tokens: list[str]) -> list[dict]:
        filters = [token for token in tokens if token.startswith("Name=")]

        def matches(item: dict) -> bool:
            tags = {
                tag["Key"]: tag["Value"]
                for tag in item.get("Tags", [])
            }
            fields = {
                "instance-id": "InstanceId",
                "volume-id": "VolumeId",
                "group-id": "GroupId",
                "group-name": "GroupName",
                "vpc-id": "VpcId",
                "key-name": "KeyName",
            }
            for item_filter in filters:
                name, values = item_filter.removeprefix("Name=").split(",Values=", 1)
                allowed = values.split(",")
                actual = tags.get(name.removeprefix("tag:")) if name.startswith("tag:") else item.get(fields.get(name, ""))
                if str(actual or "") not in allowed:
                    return False
            return True

        return [item for item in items if matches(item)]

    def fake_aws_runner(self, cmd: list[str], **_kwargs):
        import subprocess
        self.calls.append(cmd)
        # Strip 'aws', '--region <r>', '--profile <p>', '--output <o>'
        tokens = []
        i = 1
        while i < len(cmd):
            if cmd[i] in ("--region", "--profile", "--output"):
                i += 2
            else:
                tokens.append(cmd[i])
                i += 1
        svc, op = tokens[0], tokens[1]
        out = ""
        err = ""
        rc = 0
        if (
            svc == "s3api"
            and "--bucket" in tokens
            and "--expected-bucket-owner" in tokens
        ):
            bucket = tokens[tokens.index("--bucket") + 1]
            expected_owner = tokens[
                tokens.index("--expected-bucket-owner") + 1
            ]
            actual_owner = self.cloud.get("bucket_owners", {}).get(
                bucket,
                self.cloud["account_id"],
            )
            if expected_owner != actual_owner:
                return subprocess.CompletedProcess(
                    cmd,
                    1,
                    stdout="",
                    stderr=(
                        "An error occurred (403) because the bucket owner does not "
                        "match the expected owner"
                    ),
                )
        if (svc, op) == ("sts", "get-caller-identity"):
            out = json.dumps(
                {
                    "Account": self.cloud["account_id"],
                    "Arn": self.cloud.get(
                        "caller_arn",
                        "arn:aws:iam::123456789012:user/ik2619",
                    ),
                }
            )
        elif (svc, op) == ("ssm", "get-parameter"):
            out = "ami-0ubuntu2404amd64"
        elif (svc, op) == ("ec2", "describe-instances"):
            instances = list(self.cloud["instances"])
            if "--instance-ids" in tokens:
                instance_id = tokens[tokens.index("--instance-ids") + 1]
                instances = [
                    item for item in instances if item["InstanceId"] == instance_id
                ]
            else:
                instances = self._filtered(instances, tokens)
            out = json.dumps({"Reservations": [{"Instances": instances}]})
        elif (svc, op) == ("ec2", "describe-volumes"):
            out = json.dumps(
                {"Volumes": self._filtered(list(self.cloud["volumes"]), tokens)}
            )
        elif (svc, op) == ("ec2", "describe-security-groups"):
            out = json.dumps(
                {"SecurityGroups": self._filtered(list(self.cloud["sgs"]), tokens)}
            )
        elif (svc, op) == ("ec2", "describe-key-pairs"):
            out = json.dumps(
                {"KeyPairs": self._filtered(list(self.cloud["keys"]), tokens)}
            )
        elif (svc, op) == ("ec2", "describe-security-group-rules"):
            out = json.dumps(
                {
                    "SecurityGroupRules": self._filtered(
                        list(self.cloud["rules"]),
                        tokens,
                    )
                }
            )
        elif (svc, op) == ("ec2", "create-key-pair"):
            kname = tokens[tokens.index("--key-name") + 1]
            self.cloud["keys"].append(
                {
                    "KeyName": kname,
                    "Tags": self._tag_spec(tokens, "key-pair"),
                }
            )
            out = json.dumps({"KeyName": kname, "KeyMaterial": "-----BEGIN OPENSSH PRIVATE KEY-----\nalpha\n"})
        elif (svc, op) == ("ec2", "create-security-group"):
            gname = tokens[tokens.index("--group-name") + 1]
            sg_seq = self.cloud.get("sg_seq", 0)
            self.cloud["sg_seq"] = sg_seq + 1
            gid = "sg-0alpha123" if sg_seq == 0 else f"sg-0alpha{123 + sg_seq}"
            group = {
                "GroupId": gid,
                "GroupName": gname,
                "Tags": self._tag_spec(tokens, "security-group"),
            }
            if "--vpc-id" in tokens:
                group["VpcId"] = tokens[tokens.index("--vpc-id") + 1]
            self.cloud["sgs"].append(group)
            self.cloud["rules"].append(
                {
                    "SecurityGroupRuleId": f"sgr-0egress-{sg_seq}",
                    "GroupId": gid,
                    "IsEgress": True,
                    "IpProtocol": "-1",
                    "CidrIpv4": "0.0.0.0/0",
                }
            )
            out = json.dumps({"GroupId": gid})
        elif (svc, op) == ("ec2", "authorize-security-group-ingress"):
            gid = tokens[tokens.index("--group-id") + 1]
            protocol = tokens[tokens.index("--protocol") + 1]
            port = int(tokens[tokens.index("--port") + 1])
            cidr = tokens[tokens.index("--cidr") + 1]
            duplicate = any(
                not rule["IsEgress"]
                and rule["GroupId"] == gid
                and rule.get("IpProtocol") == protocol
                and rule.get("FromPort") == port
                and rule.get("ToPort") == port
                and rule.get("CidrIpv4") == cidr
                for rule in self.cloud["rules"]
            )
            if duplicate:
                rc = 1
                err = "An error occurred (InvalidPermission.Duplicate)"
            else:
                rule = {
                    "SecurityGroupRuleId": "sgr-0ingress",
                    "GroupId": gid,
                    "IsEgress": False,
                    "IpProtocol": protocol,
                    "FromPort": port,
                    "ToPort": port,
                    "CidrIpv4": cidr,
                    "Tags": self._tag_spec(tokens, "security-group-rule"),
                }
                self.cloud["rules"].append(rule)
                out = json.dumps({"SecurityGroupRules": [rule]})
        elif (svc, op) == ("ec2", "revoke-security-group-ingress"):
            rule_id = tokens[tokens.index("--security-group-rule-ids") + 1]
            self.cloud["rules"] = [
                rule
                for rule in self.cloud["rules"]
                if rule["SecurityGroupRuleId"] != rule_id
            ]
        elif (svc, op) == ("ec2", "create-tags"):
            if self.cloud.get("fail_rule_tagging"):
                rc = 1
        elif (svc, op) == ("ec2", "run-instances"):
            inst_seq = self.cloud.get("inst_seq", 0)
            self.cloud["inst_seq"] = inst_seq + 1
            iid = "i-0alpha999" if inst_seq == 0 else f"i-0alpha{999 + inst_seq}"
            vid = "vol-0alpha1" if inst_seq == 0 else f"vol-0alpha{1 + inst_seq}"
            ip_addr = f"198.51.100.{42 + inst_seq}"
            itype = tokens[tokens.index("--instance-type") + 1]
            self.cloud["instances"].append(
                {
                    "InstanceId": iid,
                    "State": {"Name": "running"},
                    "InstanceType": itype,
                    "PublicIpAddress": ip_addr,
                    "Tags": self._tag_spec(tokens, "instance"),
                }
            )
            self.cloud["volumes"].append(
                {
                    "VolumeId": vid,
                    "State": "available",
                    "Tags": self._tag_spec(tokens, "volume"),
                }
            )
            out = json.dumps({"Instances": [{"InstanceId": iid}]})
        elif (svc, op) == ("ec2", "terminate-instances"):
            ids = set(tokens[tokens.index("--instance-ids") + 1 :])
            for inst in self.cloud["instances"]:
                if inst["InstanceId"] in ids:
                    inst["State"] = {"Name": "terminated"}
            out = "terminated"
        elif (svc, op) == ("ec2", "delete-volume"):
            vid = tokens[tokens.index("--volume-id") + 1]
            if vid in self.cloud.get("fail_delete_volumes", set()):
                rc = 1
            else:
                self.cloud["volumes"] = [
                    v for v in self.cloud["volumes"] if v["VolumeId"] != vid
                ]
        elif (svc, op) == ("ec2", "delete-security-group"):
            gid = tokens[tokens.index("--group-id") + 1]
            self.cloud["sgs"] = [g for g in self.cloud["sgs"] if g["GroupId"] != gid]
            self.cloud["rules"] = [
                rule for rule in self.cloud["rules"] if rule["GroupId"] != gid
            ]
        elif (svc, op) == ("ec2", "delete-key-pair"):
            kname = tokens[tokens.index("--key-name") + 1]
            self.cloud["keys"] = [k for k in self.cloud["keys"] if k["KeyName"] != kname]
        elif (svc, op) == ("s3api", "head-bucket"):
            bname = tokens[tokens.index("--bucket") + 1]
            if bname in self.cloud.get("forbidden_buckets", set()):
                return subprocess.CompletedProcess(
                    cmd,
                    1,
                    stdout="",
                    stderr="An error occurred (403) when calling the HeadBucket operation: Forbidden",
                )
            if bname not in self.cloud["buckets"]:
                return subprocess.CompletedProcess(
                    cmd,
                    1,
                    stdout="",
                    stderr="An error occurred (404) when calling the HeadBucket operation: Not Found",
                )
            rc = 0
        elif (svc, op) == ("s3api", "list-buckets"):
            if self.cloud.get("fail_list_buckets"):
                rc = 1
                err = "list buckets unavailable"
            else:
                prefix = (
                    tokens[tokens.index("--prefix") + 1]
                    if "--prefix" in tokens
                    else ""
                )
                out = json.dumps(
                    {
                        "Buckets": [
                            {"Name": bucket}
                            for bucket in sorted(self.cloud["buckets"])
                            if bucket.startswith(prefix)
                        ]
                    }
                )
        elif (svc, op) == ("s3api", "get-bucket-location"):
            bname = tokens[tokens.index("--bucket") + 1]
            if bname not in self.cloud["buckets"]:
                rc = 1
            else:
                region = self.cloud.get("bucket_regions", {}).get(
                    bname,
                    "us-east-1",
                )
                out = json.dumps(
                    {
                        "LocationConstraint": (
                            None if region == "us-east-1" else region
                        )
                    }
                )
        elif (svc, op) == ("s3api", "create-bucket"):
            bname = tokens[tokens.index("--bucket") + 1]
            self.cloud["buckets"].add(bname)
            self.cloud.setdefault("bucket_owners", {})[bname] = self.cloud[
                "account_id"
            ]
            self.cloud["bucket_objects"].setdefault(bname, set())
            out = json.dumps({"Location": f"/{bname}"})
        elif (svc, op) == ("s3api", "put-bucket-tagging"):
            bname = tokens[tokens.index("--bucket") + 1]
            if bname in self.cloud.get("fail_bucket_tagging", set()):
                rc = 1
            else:
                tagging = tokens[tokens.index("--tagging") + 1]
                self.cloud.setdefault("bucket_tags", {})[bname] = json.loads(tagging)[
                    "TagSet"
                ]
        elif (svc, op) == ("s3api", "get-bucket-tagging"):
            bname = tokens[tokens.index("--bucket") + 1]
            tags = self.cloud.get("bucket_tags", {}).get(bname)
            if tags is None:
                rc = 1
            else:
                out = json.dumps({"TagSet": tags})
        elif (svc, op) == ("s3api", "list-objects-v2"):
            bname = tokens[tokens.index("--bucket") + 1]
            out = json.dumps(
                {
                    "Contents": [
                        {"Key": key}
                        for key in sorted(
                            self.cloud["bucket_objects"].get(bname, set())
                        )
                    ]
                }
            )
        elif (svc, op) == ("s3api", "put-object"):
            bname = tokens[tokens.index("--bucket") + 1]
            key = tokens[tokens.index("--key") + 1]
            self.cloud["bucket_objects"].setdefault(bname, set()).add(key)
            self.cloud.setdefault("bucket_payloads", {}).setdefault(bname, {})[key] = Path(tokens[tokens.index("--body") + 1]).read_bytes()
            out = json.dumps({"ETag": '"fake"'})
        elif (svc, op) == ("s3api", "get-object"):
            bname = tokens[tokens.index("--bucket") + 1]
            key = tokens[tokens.index("--key") + 1]
            payload = self.cloud.get("bucket_payloads", {}).get(bname, {}).get(key)
            if payload is None:
                rc = 1
            else:
                Path(tokens[-1]).write_bytes(payload)
                out = json.dumps({"ContentLength": len(payload)})
        elif (svc, op) == ("s3api", "list-object-versions"):
            bname = tokens[tokens.index("--bucket") + 1]
            out = json.dumps(
                {
                    "Versions": [
                        {"Key": key, "VersionId": "null"}
                        for key in sorted(
                            self.cloud["bucket_objects"].get(bname, set())
                        )
                    ],
                    "DeleteMarkers": [],
                }
            )
        elif (svc, op) == ("s3api", "delete-objects"):
            bname = tokens[tokens.index("--bucket") + 1]
            payload = json.loads(tokens[tokens.index("--delete") + 1])
            for item in payload.get("Objects", []):
                self.cloud["bucket_objects"].setdefault(bname, set()).discard(
                    item["Key"]
                )
            out = json.dumps({"Deleted": payload.get("Objects", [])})
        elif (svc, op) == ("s3api", "delete-bucket"):
            bname = tokens[tokens.index("--bucket") + 1]
            if bname in self.cloud.get("fail_delete_buckets", set()):
                rc = 1
            elif self.cloud["bucket_objects"].get(bname):
                rc = 1
            else:
                self.cloud["buckets"].discard(bname)
                self.cloud["bucket_objects"].pop(bname, None)
                self.cloud.get("bucket_owners", {}).pop(bname, None)
        elif (svc, op) == ("s3", "presign"):
            out = "https://s3.amazonaws.com/presigned/index.html"
        return subprocess.CompletedProcess(cmd, rc, stdout=out, stderr=err)

    def test_up_deploy_status_and_collapse_tear_down_all_resources(self):
        self.write(self.payload())
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        state = self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            spot=True,
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9\n",
        )
        self.assertEqual(state["phase"], "alpha")
        self.assertEqual(state["instance_id"], "i-0alpha999")
        self.assertEqual(state["ssh_cidr"], "203.0.113.9/32")
        self.assertEqual(
            state["bucket"],
            "ai-forking-ik2619-branchbench-aws-site-123456789012-us-east-1",
        )
        self.assertEqual(state["instance_type"], "t3a.xlarge")
        self.assertEqual(state["daplab_project"], "ai-forking")
        self.assertEqual(state["billing_tag1"], "ik2619")
        self.assertTrue((self.runs / "aws_state.json").is_file())
        self.assertTrue((self.runs / "branchbench-aws.pem").is_file())
        run_call = next(call for call in self.calls if "run-instances" in call)
        self.assertEqual(
            run_call[run_call.index("--instance-type") + 1], "t3a.xlarge"
        )
        self.assertEqual(
            run_call[run_call.index("--credit-specification") + 1],
            "CpuCredits=standard",
        )
        self.assertEqual(
            run_call[
                run_call.index("--instance-initiated-shutdown-behavior") + 1
            ],
            "terminate",
        )
        block_devices = json.loads(
            run_call[run_call.index("--block-device-mappings") + 1]
        )
        self.assertEqual(block_devices[0]["Ebs"]["VolumeSize"], 64)
        self.assertTrue(block_devices[0]["Ebs"]["Encrypted"])
        tag_specs = [part for part in run_call if part.startswith("ResourceType=")]
        self.assertEqual(
            {spec.split(",", 1)[0] for spec in tag_specs},
            {
                "ResourceType=instance",
                "ResourceType=volume",
                "ResourceType=network-interface",
                "ResourceType=spot-instances-request",
            },
        )
        create_bucket_call = next(
            call for call in self.calls if "create-bucket" in call
        )
        create_bucket_config = json.loads(
            create_bucket_call[
                create_bucket_call.index("--create-bucket-configuration") + 1
            ]
        )
        self.assertNotIn("LocationConstraint", create_bucket_config)
        self.assertIn(
            {"Key": "project", "Value": "ai-forking"},
            create_bucket_config["Tags"],
        )
        self.assertIn(
            {"Key": "billing-tag1", "Value": "ik2619"},
            create_bucket_config["Tags"],
        )
        self.assertIn(
            {"Key": "Name", "Value": state["bucket"]},
            create_bucket_config["Tags"],
        )
        for call in self.calls:
            for spec in (part for part in call if part.startswith("ResourceType=")):
                self.assertIn("{Key=project,Value=ai-forking}", spec)
                self.assertIn("{Key=billing-tag1,Value=ik2619}", spec)
                self.assertIn("Value=ai-forking-ik2619-", spec)
        self.assertIn(
            {"Key": "project", "Value": "ai-forking"},
            self.cloud["bucket_tags"][state["bucket"]],
        )
        self.assertIn(
            {"Key": "billing-tag1", "Value": "ik2619"},
            self.cloud["bucket_tags"][state["bucket"]],
        )
        self.assertTrue(
            any("put-bucket-encryption" in call for call in self.calls),
            "alpha buckets must explicitly enable encryption at rest",
        )
        ingress_call = next(
            call for call in self.calls if "authorize-security-group-ingress" in call
        )
        ingress_tags = ingress_call[
            ingress_call.index("--tag-specifications") + 1
        ]
        self.assertIn("ResourceType=security-group-rule", ingress_tags)
        self.assertIn("{Key=project,Value=ai-forking}", ingress_tags)
        self.assertIn("{Key=billing-tag1,Value=ik2619}", ingress_tags)
        rule_tag_calls = [call for call in self.calls if "create-tags" in call]
        self.assertEqual(len(rule_tag_calls), 2)
        for call in rule_tag_calls:
            self.assertIn("Key=project,Value=ai-forking", call)
            self.assertIn("Key=billing-tag1,Value=ik2619", call)
        filtered_describes = [
            call
            for call in self.calls
            if "--filters" in call
            and any(
                operation in call
                for operation in (
                    "describe-instances",
                    "describe-volumes",
                    "describe-security-groups",
                    "describe-key-pairs",
                )
            )
        ]
        self.assertTrue(filtered_describes)
        for call in filtered_describes:
            self.assertIn("Name=tag:project,Values=ai-forking", call)
            self.assertIn("Name=tag:billing-tag1,Values=ik2619", call)

        # Duplicate `up` while active refuses to leak a second instance
        with self.assertRaisesRegex(self.aws_runner.AwsError, "already has an EC2 instance"):
            self.aws_runner.up(
                aws=aws,
                identity=self.identity,
                stack="branchbench-aws",
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )

        self.cloud["bucket_objects"][state["bucket"]].add("stale.txt")
        deployed = self.aws_runner.deploy_site(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertTrue((self.site / "alpha" / "index.html").is_file())
        self.assertEqual(deployed["bucket"], state["bucket"])
        self.assertIn("index.html", self.cloud["bucket_objects"][state["bucket"]])
        self.assertNotIn("stale.txt", self.cloud["bucket_objects"][state["bucket"]])
        self.assertFalse(any("sync" in call for call in self.calls))

        active_status = self.aws_runner.status(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertFalse(active_status["collapsed"])

        # Even if state file is completely lost before collapse, tag discovery (including list-buckets + tag check) tears everything down
        (self.runs / "aws_state.json").unlink()
        collapsed = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertTrue(collapsed["collapsed"])
        self.assertEqual(collapsed["terminated_instances"], ["i-0alpha999"])
        self.assertEqual(collapsed["deleted_volumes"], ["vol-0alpha1"])
        self.assertEqual(collapsed["deleted_security_groups"], ["sg-0alpha123"])
        self.assertEqual(collapsed["deleted_bucket"], state["bucket"])
        self.assertEqual(collapsed["ongoing_aws_cost"], "$0.00/hr")
        self.assertFalse((self.site / "alpha").exists())
        self.assertFalse((self.runs / "aws_state.json").exists())
        self.assertFalse((self.runs / "branchbench-aws.pem").exists())
        for call in self.calls:
            if (
                "s3api" in call
                and "--bucket" in call
                and "create-bucket" not in call
            ):
                self.assertIn("--expected-bucket-owner", call)
                self.assertEqual(
                    call[call.index("--expected-bucket-owner") + 1],
                    self.identity.account_id,
                )

        final_status = self.aws_runner.status(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertTrue(final_status["collapsed"])

    def test_daplab_identity_region_state_and_bucket_creation_fail_closed(self):
        with self.assertRaisesRegex(self.aws_runner.AwsError, "--daplab-project"):
            self.aws_runner.DaplabIdentity(
                "bad project",
                "ik2619",
                "123456789012",
            )
        with self.assertRaisesRegex(self.aws_runner.AwsError, "--daplab-account-id"):
            self.aws_runner.DaplabIdentity("ai-forking", "ik2619", "bad")
        with self.assertRaisesRegex(self.aws_runner.AwsError, "IAM user"):
            self.aws_runner.verify_caller_owner(
                {
                    "account_id": "123456789012",
                    "arn": "arn:aws:iam::123456789012:user/another-user",
                },
                self.identity,
            )

        east = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )
        self.cloud["account_id"] = "999999999999"
        self.cloud["caller_arn"] = "arn:aws:iam::999999999999:user/ik2619"
        with self.assertRaisesRegex(self.aws_runner.AwsError, "daplab-account-id"):
            self.aws_runner.up(
                aws=east,
                identity=self.identity,
                ssh_cidr="203.0.113.9/32",
                runs_dir=self.runs,
            )
        self.assertFalse(
            any(
                operation in call
                for call in self.calls
                for operation in (
                    "create-key-pair",
                    "create-security-group",
                    "create-bucket",
                    "run-instances",
                )
            )
        )
        self.cloud["account_id"] = self.identity.account_id
        self.cloud["caller_arn"] = (
            "arn:aws:iam::123456789012:user/ik2619"
        )
        self.calls.clear()

        west = self.aws_runner.AwsCli(
            region="us-west-2",
            dry_run=True,
            runner=self.fake_aws_runner,
        )
        with self.assertRaisesRegex(self.aws_runner.AwsError, "locked to us-east-1"):
            self.aws_runner.up(
                aws=west,
                identity=self.identity,
                ssh_cidr="203.0.113.9/32",
                runs_dir=self.runs,
            )

        bad_state = {
            "daplab_project": "another-project",
            "billing_tag1": "ik2619",
        }
        self.aws_runner.save_state(bad_state, self.runs)
        with self.assertRaisesRegex(self.aws_runner.AwsError, "does not match"):
            self.aws_runner.status(
                aws=east,
                identity=self.identity,
                runs_dir=self.runs,
                board=self.board,
            )
        self.aws_runner.state_file_path(self.runs).unlink()

        aws = east
        bucket = self.aws_runner.default_bucket_name(
            "branchbench-aws",
            "123456789012",
            "us-east-1",
            self.identity,
        )
        self.cloud.setdefault("fail_bucket_tagging", set()).add(bucket)
        with self.assertRaises(self.aws_runner.AwsError):
            self.aws_runner.up(
                aws=aws,
                identity=self.identity,
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )
        self.assertNotIn(bucket, self.cloud["buckets"])

    def test_live_commands_reject_a_caller_other_than_owner(self):
        self.aws_runner.save_state(
            {
                "phase": "alpha",
                "stack": "branchbench-aws",
                "daplab_project": self.identity.project,
                "billing_tag1": self.identity.owner,
                "region": "us-east-1",
                "account_id": "123456789012",
            },
            self.runs,
        )
        self.cloud["caller_arn"] = (
            "arn:aws:iam::123456789012:user/another-user"
        )
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )
        commands = {
            "run": lambda: self.aws_runner.run_benchmarks(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
            ),
            "deploy-site": lambda: self.aws_runner.deploy_site(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
            ),
            "status": lambda: self.aws_runner.status(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
            ),
            "collapse": lambda: self.aws_runner.collapse(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
            ),
        }
        for command, invoke in commands.items():
            with self.subTest(command=command):
                self.calls.clear()
                with self.assertRaisesRegex(self.aws_runner.AwsError, "IAM user"):
                    invoke()
                self.assertTrue(
                    any("get-caller-identity" in call for call in self.calls)
                )
                self.assertFalse(
                    any(
                        operation in call
                        for call in self.calls
                        for operation in (
                            "terminate-instances",
                            "delete-security-group",
                            "delete-key-pair",
                            "delete-bucket",
                            "sync",
                        )
                    )
                )

    def test_collapse_ignores_unverified_state_resource_references(self):
        foreign_file = self.board / "must-not-delete.pem"
        foreign_file.write_text("foreign", encoding="utf-8")
        foreign_bucket = "ai-forking-ik2619-foreign-production"
        foreign_tags = [
            {"Key": "project", "Value": "another-project"},
            {"Key": "billing-tag1", "Value": "another-user"},
            {"Key": "Project", "Value": "OtherApp"},
            {"Key": "Phase", "Value": "prod"},
        ]
        self.cloud.update(
            {
                "instances": [
                    {
                        "InstanceId": "i-foreign",
                        "State": {"Name": "running"},
                        "InstanceType": "m7a.2xlarge",
                        "PublicIpAddress": "198.51.100.200",
                        "Tags": foreign_tags,
                    }
                ],
                "volumes": [],
                "sgs": [
                    {
                        "GroupId": "sg-foreign",
                        "GroupName": "foreign-production-sg",
                        "Tags": foreign_tags,
                    }
                ],
                "keys": [
                    {
                        "KeyName": "foreign-production-key",
                        "Tags": foreign_tags,
                    }
                ],
                "buckets": {foreign_bucket},
            }
        )
        self.cloud.setdefault("bucket_tags", {})[foreign_bucket] = foreign_tags
        self.aws_runner.save_state(
            {
                "phase": "alpha",
                "stack": "branchbench-aws",
                "daplab_project": self.identity.project,
                "billing_tag1": self.identity.owner,
                "region": "us-east-1",
                "account_id": "123456789012",
                "instance_id": "i-foreign",
                "security_group_id": "sg-foreign",
                "key_name": "foreign-production-key",
                "key_path": str(foreign_file),
                "bucket": foreign_bucket,
            },
            self.runs,
        )
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        collapsed = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            board=self.board,
            runs_dir=self.runs,
        )

        self.assertFalse(collapsed["collapsed"])
        self.assertEqual(collapsed["terminated_instances"], [])
        self.assertEqual(collapsed["deleted_security_groups"], [])
        self.assertEqual(collapsed["deleted_key_pairs"], [])
        self.assertEqual(collapsed["deleted_buckets"], [])
        self.assertEqual(
            collapsed["unverified_resources"],
            [
                {"type": "instance", "id": "i-foreign"},
                {"type": "security_group", "id": "sg-foreign"},
                {"type": "key_pair", "id": "foreign-production-key"},
            ],
        )
        self.assertIn(foreign_bucket, collapsed["remaining_buckets"])
        self.assertTrue(foreign_file.is_file())
        self.assertIn(foreign_bucket, self.cloud["buckets"])
        retained = self.aws_runner.load_state(self.runs)
        self.assertEqual(retained["instance_id"], "i-foreign")
        self.assertEqual(retained["security_group_id"], "sg-foreign")
        self.assertEqual(retained["key_name"], "foreign-production-key")
        for operation in (
            "terminate-instances",
            "delete-security-group",
            "delete-key-pair",
            "delete-bucket",
        ):
            self.assertFalse(any(operation in call for call in self.calls))

    def test_collapse_rejects_wrong_region_and_account_before_deletion(self):
        state = {
            "phase": "alpha",
            "stack": "branchbench-aws",
            "daplab_project": self.identity.project,
            "billing_tag1": self.identity.owner,
            "region": "us-west-2",
            "account_id": "123456789012",
        }
        self.aws_runner.save_state(state, self.runs)
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        with self.assertRaisesRegex(self.aws_runner.AwsError, "us-west-2"):
            self.aws_runner.collapse(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
            )
        self.assertFalse(any("delete-" in part for call in self.calls for part in call))

        state["region"] = "us-east-1"
        state["account_id"] = self.identity.account_id
        self.aws_runner.save_state(state, self.runs)
        self.cloud["account_id"] = "999999999999"
        self.cloud["caller_arn"] = "arn:aws:iam::999999999999:user/ik2619"
        self.calls.clear()
        with self.assertRaisesRegex(self.aws_runner.AwsError, "daplab-account-id"):
            self.aws_runner.collapse(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
            )
        self.assertTrue(any("get-caller-identity" in call for call in self.calls))
        self.assertFalse(any("delete-" in part for call in self.calls for part in call))

    def test_state_loss_partial_collapse_can_retry(self):
        self.cloud["volumes"] = [
            {
                "VolumeId": "vol-0alpha1",
                "State": "available",
                "Tags": self.aws_runner.resource_tags(
                    "branchbench-aws",
                    self.identity,
                    self.identity.resource_name("branchbench-aws-root"),
                ),
            }
        ]
        volume_id = self.cloud["volumes"][0]["VolumeId"]
        self.cloud["fail_delete_volumes"] = {volume_id}
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        partial = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            board=self.board,
            runs_dir=self.runs,
        )

        self.assertFalse(partial["collapsed"])
        recovered = self.aws_runner.load_state(self.runs)
        self.assertEqual(recovered["daplab_project"], self.identity.project)
        self.assertEqual(recovered["billing_tag1"], self.identity.owner)
        self.cloud["fail_delete_volumes"].clear()

        retried = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertTrue(retried["collapsed"])
        self.assertFalse(self.aws_runner.state_file_path(self.runs).exists())

    def test_state_loss_does_not_delete_bucket_from_another_region(self):
        bucket = "ai-forking-ik2619-branchbench-aws-site-west"
        self.cloud.update(
            {
                "instances": [],
                "volumes": [],
                "sgs": [],
                "keys": [],
                "buckets": {bucket},
                "bucket_regions": {bucket: "us-west-2"},
            }
        )
        self.cloud.setdefault("bucket_tags", {})[bucket] = [
            {"Key": "project", "Value": self.identity.project},
            {"Key": "billing-tag1", "Value": self.identity.owner},
            {"Key": "Project", "Value": "BranchBenchLeaderboard"},
            {"Key": "Phase", "Value": "alpha"},
            {"Key": "Stack", "Value": "branchbench-aws"},
        ]
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        result = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            board=self.board,
            runs_dir=self.runs,
        )

        self.assertFalse(result["collapsed"])
        self.assertEqual(
            result["wrong_region_buckets"],
            [{"bucket": bucket, "region": "us-west-2"}],
        )
        self.assertIn(bucket, self.cloud["buckets"])
        self.assertFalse(any("delete-bucket" in call for call in self.calls))

    def test_state_loss_ignores_unrelated_shared_account_resources(self):
        unrelated_bucket = "another-project-someone-production-data"
        foreign_tags = [
            {"Key": "project", "Value": "another-project"},
            {"Key": "billing-tag1", "Value": "another-user"},
            {"Key": "Project", "Value": "OtherApp"},
            {"Key": "Phase", "Value": "prod"},
            {"Key": "Stack", "Value": "production"},
        ]
        self.cloud.update(
            {
                "instances": [
                    {
                        "InstanceId": "i-foreign",
                        "State": {"Name": "running"},
                        "InstanceType": "m7a.2xlarge",
                        "PublicIpAddress": "198.51.100.200",
                        "Tags": foreign_tags,
                    }
                ],
                "volumes": [
                    {
                        "VolumeId": "vol-foreign",
                        "State": "available",
                        "Tags": foreign_tags,
                    }
                ],
                "sgs": [
                    {
                        "GroupId": "sg-foreign",
                        "GroupName": "another-project-production",
                        "Tags": foreign_tags,
                    }
                ],
                "keys": [
                    {
                        "KeyName": "another-project-production",
                        "Tags": foreign_tags,
                    }
                ],
                "buckets": {unrelated_bucket},
            }
        )
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        result = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            board=self.board,
            runs_dir=self.runs,
        )

        self.assertTrue(result["collapsed"])
        self.assertEqual(self.cloud["instances"][0]["State"]["Name"], "running")
        self.assertEqual(self.cloud["volumes"][0]["VolumeId"], "vol-foreign")
        self.assertEqual(self.cloud["sgs"][0]["GroupId"], "sg-foreign")
        self.assertEqual(self.cloud["keys"][0]["KeyName"], "another-project-production")
        self.assertIn(unrelated_bucket, self.cloud["buckets"])
        list_call = next(call for call in self.calls if "list-buckets" in call)
        self.assertEqual(
            list_call[list_call.index("--prefix") + 1],
            f"{self.identity.name_prefix}-",
        )
        self.assertFalse(
            any(
                unrelated_bucket in call
                and (
                    "get-bucket-location" in call
                    or "get-bucket-tagging" in call
                    or "delete-bucket" in call
                )
                for call in self.calls
            )
        )

    def test_bucket_discovery_uses_the_owner_prefix_and_fails_closed(self):
        bucket = "ai-forking-ik2619-orphan-alpha-site"
        self.cloud["buckets"] = {bucket}
        self.cloud.setdefault("bucket_tags", {})[bucket] = (
            self.aws_runner.resource_tags(
                "branchbench-aws",
                self.identity,
                bucket,
            )
        )
        self.aws_runner.save_state(
            {
                "phase": "alpha",
                "stack": "branchbench-aws",
                "daplab_project": self.identity.project,
                "billing_tag1": self.identity.owner,
                "account_id": self.identity.account_id,
                "region": "us-east-1",
                "bucket": "",
            },
            self.runs,
        )
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        recovered = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            board=self.board,
            runs_dir=self.runs,
        )

        self.assertTrue(recovered["collapsed"])
        self.assertEqual(recovered["deleted_buckets"], [bucket])
        list_call = next(call for call in self.calls if "list-buckets" in call)
        self.assertEqual(
            list_call[list_call.index("--prefix") + 1],
            f"{self.identity.name_prefix}-",
        )

        self.calls.clear()
        self.cloud["fail_list_buckets"] = True
        unresolved = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            keep_bucket=True,
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertFalse(unresolved["collapsed"])
        self.assertEqual(
            unresolved["ongoing_aws_cost"],
            "partial (see remaining resources)",
        )
        self.assertTrue(self.aws_runner.state_file_path(self.runs).is_file())

    def test_reused_security_group_replaces_stale_ssh_cidr(self):
        stack = "branchbench-aws"
        group_id = "sg-0alpha123"
        self.cloud["sgs"] = [
            {
                "GroupId": group_id,
                "GroupName": self.identity.resource_name(f"{stack}-sg"),
                "Tags": self.aws_runner.resource_tags(
                    stack,
                    self.identity,
                    self.identity.resource_name(f"{stack}-sg"),
                ),
            }
        ]
        self.cloud["rules"] = [
            {
                "SecurityGroupRuleId": "sgr-egress",
                "GroupId": group_id,
                "IsEgress": True,
                "IpProtocol": "-1",
                "CidrIpv4": "0.0.0.0/0",
            },
            {
                "SecurityGroupRuleId": "sgr-stale",
                "GroupId": group_id,
                "IsEgress": False,
                "IpProtocol": "tcp",
                "FromPort": 22,
                "ToPort": 22,
                "CidrIpv4": "198.51.100.1/32",
            },
        ]
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        returned_id = self.aws_runner.ensure_security_group(
            aws,
            stack,
            self.identity,
            "203.0.113.9/32",
        )

        self.assertEqual(returned_id, group_id)
        ingress = [rule for rule in self.cloud["rules"] if not rule["IsEgress"]]
        self.assertEqual(len(ingress), 1)
        self.assertEqual(ingress[0]["CidrIpv4"], "203.0.113.9/32")
        revoke = next(
            call for call in self.calls if "revoke-security-group-ingress" in call
        )
        self.assertIn("sgr-stale", revoke)

    def test_run_pulls_results_keeps_bucket_and_collapses_worker(self):
        import subprocess
        self.write(self.payload())
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        unrelated_key = self.board / "must-not-use.pem"
        unrelated_key.write_text("foreign", encoding="utf-8")
        state = self.aws_runner.load_state(self.runs)
        state["public_ip"] = "203.0.113.250"
        state["key_path"] = str(unrelated_key)
        self.aws_runner.save_state(state, self.runs)
        ssh_rsync_calls = []

        def fake_cmd_runner(cmd: list[str], **_kwargs):
            ssh_rsync_calls.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        rc = self.aws_runner.run_benchmarks(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            preset="mini",
            systems="dolt dolt_mysql",
            collapse_after=True,
            board=self.board,
            runs_dir=self.runs,
            cmd_runner=fake_cmd_runner,
        )
        self.assertEqual(rc, 0)
        self.assertEqual(len(ssh_rsync_calls), 4, "wait for bootstrap, rsync up, ssh worker run, rsync pull")
        self.assertTrue((self.site / "alpha" / "data.js").is_file())
        self.assertTrue((self.runs / "aws_state.json").exists(), "the state retains the S3 site bucket")
        self.assertEqual(self.cloud["sgs"], [])
        self.assertEqual(len(self.cloud["buckets"]), 1)
        rendered_calls = "\n".join(" ".join(call) for call in ssh_rsync_calls)
        self.assertIn("198.51.100.42", rendered_calls)
        self.assertNotIn("203.0.113.250", rendered_calls)
        self.assertNotIn(str(unrelated_key), rendered_calls)
        self.assertTrue(unrelated_key.is_file())

    def test_pilot_selection_is_planned_without_aws_and_reaches_the_worker(self):
        import contextlib
        import io
        import subprocess

        live = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.up(aws=live, identity=self.identity, runs_dir=self.runs, http_getter=lambda _url: "203.0.113.9")
        self.calls.clear()
        selection = dict(systems="dolt_mysql", lane="all", preset="mini", scales="1", verbs="branch,delete",
                         axes="scale", macro_mode="both", micro_deadline_min=60, macro_deadline_min=20)
        planned = io.StringIO()
        with contextlib.redirect_stdout(planned):
            rc = self.aws_runner.run_benchmarks(
                aws=self.aws_runner.AwsCli(region="us-east-1", dry_run=True, runner=self.fake_aws_runner),
                identity=self.identity, board=self.board, runs_dir=self.runs, **selection,
                cmd_runner=lambda *_a, **_k: self.fail("a dry run starts no command"))
        self.assertEqual(rc, 0)
        self.assertEqual(self.calls, [], "the plan calls no AWS API")
        remote = json.loads(planned.getvalue())["remote_cmd"]
        for part in ("--systems dolt_mysql", "--preset mini", "--scales 1", "--verbs branch,delete", "--axes scale",
                     "--macro-mode both", "--micro-deadline-min 60", "--macro-deadline-min 20", "--batch-deadline-min 300"):
            self.assertIn(part, remote)
        self.assertNotIn("--resume", remote)

        # A wrong selection is refused before any command or AWS call.
        for bad in ({"scales": "3"}, {"verbs": "branch,log"}, {"axes": "nope"}, {"macro_mode": "fast"},
                    {"micro_deadline_min": 301}, {"resume": True, "engine_commit": "a" * 40, "deploy_site_after": False}):
            with self.subTest(bad), self.assertRaises(self.aws_runner.AwsError):
                self.aws_runner.run_benchmarks(aws=live, identity=self.identity, board=self.board, runs_dir=self.runs,
                                                    **{**selection, **bad},
                                                    cmd_runner=lambda *_a, **_k: self.fail("no command may start"))
        self.assertEqual(self.calls, [])

        # The command checks the selection before it creates the worker, so a wrong option leaves no compute behind.
        identity = ["--daplab-project", "ai-forking", "--owner", "ik2619", "--daplab-account-id", "123456789012"]
        for bad in (["--scales", "3"], ["--verbs", "branch,log"], ["--axes", "nope"], ["--micro-deadline-min", "301"],
                    ["--macro-deadline-min", "0"]):
            with self.subTest(bad), mock.patch.object(self.aws_runner, "up") as up, \
                    mock.patch.object(self.aws_runner, "run_benchmarks") as run, \
                    contextlib.redirect_stderr(io.StringIO()) as printed:
                self.assertNotEqual(self.aws_runner.main(["run", *identity, "--systems", "dolt_mysql", *bad]), 0)
                up.assert_not_called()
                run.assert_not_called()
                self.assertIn(bad[0], printed.getvalue())

        # A resumed batch gives the worker the selected system's records before the worker starts.
        self.write(self.payload(system="dolt_mysql"), system="dolt_mysql")
        commands = []

        def run_command(cmd, **_kwargs):
            commands.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        rc = self.aws_runner.run_benchmarks(aws=live, identity=self.identity, board=self.board, runs_dir=self.runs,
                                                 **selection, resume=True, collapse_after=True, cmd_runner=run_command)
        self.assertEqual(rc, 0)
        given = next(i for i, cmd in enumerate(commands) if cmd[0] == "rsync" and cmd[-1].endswith("/leaderboard/"))
        worker = next(i for i, cmd in enumerate(commands) if cmd[0] == "ssh" and "aws_worker.sh" in cmd[-1])
        self.assertLess(given, worker)
        self.assertEqual(commands[given][-2], f"{self.board}/")
        self.assertIn("--include=/dolt_mysql/verbs/***", commands[given])
        self.assertIn("--include=/dolt_mysql/macro/***", commands[given])
        self.assertFalse(any("/dolt/" in rule for rule in commands[given]), "only the selected system's records go up")
        self.assertIn("--resume", commands[worker][-1])

    def test_pr_engine_runs_only_on_worker_and_retains_unpublished_artifacts(self):
        import subprocess

        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.up(
            aws=aws, identity=self.identity, runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        commands = []

        def run_command(cmd: list[str], **kwargs):
            commands.append(cmd)
            self.assertNotIn("input", kwargs, "no controller or service credentials reach a PR worker")
            return subprocess.CompletedProcess(cmd, 1 if "leaderboard.aws_worker" in cmd[-1] else 0)

        artifacts = self.runs / "pr-results" / ("a" * 40)
        with mock.patch.object(self.aws_runner, "restore_records") as restore, \
                mock.patch.object(self.aws_runner.site, "assemble") as assemble, \
                mock.patch.object(self.aws_runner, "publish_frontend") as publish:
            rc = self.aws_runner.run_benchmarks(
                aws=aws, identity=self.identity, systems="new_database", engine_commit="a" * 40,
                machine="aws-alpha-t3a.xlarge-pr1-aaaaaaaaaaaa", deploy_site_after=False,
                collapse_after=True, board=artifacts, runs_dir=self.runs, cmd_runner=run_command,
            )
            restore.assert_not_called()
            assemble.assert_not_called()
            publish.assert_not_called()
        self.assertEqual(rc, 1, "preserve benchmark failure after artifact collection and cleanup")
        worker = next(cmd for cmd in commands if "leaderboard.aws_worker" in cmd[-1])
        self.assertEqual(worker[0], "ssh")
        self.assertIn(f"BranchBench2.git@{'a' * 40}", worker[-1])
        self.assertIn("--with", worker[-1])
        self.assertIn("--systems new_database", worker[-1])
        self.assertNotIn("--lane micro", worker[-1])
        self.assertNotIn("--lane macro", worker[-1])
        self.assertEqual(commands[-1][0], "rsync", "collect records even when the campaign fails")
        self.assertIn("-rz", commands[-1], "do not accept symlinks or special files from PR workers")
        self.assertIn("--include=*/verbs/***", commands[-1])
        self.assertIn("--include=*/macro/***", commands[-1])
        self.assertEqual(commands[-1][-1], f"{artifacts}/")
        self.assertTrue(artifacts.is_dir())
        self.assertEqual(self.cloud["sgs"], [])

    def test_invalid_pr_inputs_fail_before_provisioning(self):
        for override in (
            ["--engine-commit", "main", "--systems", "dolt_mysql"],
            ["--engine-commit", "a" * 40],
            ["--engine-commit", "a" * 40, "--systems", "../../outside"],
            ["--engine-commit", "a" * 40, "--systems", "dolt_mysql", "--client-location", "office"],
        ):
            with self.subTest(override=override), mock.patch.object(self.aws_runner, "up") as provision:
                rc = self.aws_runner.main([
                    "run", "--daplab-project", "ai-forking", "--owner", "ik2619",
                    "--daplab-account-id", "123456789012", *override,
                ])
                self.assertEqual(rc, 2)
                provision.assert_not_called()

    def test_run_archives_the_site_and_leaves_frontend_publication_to_the_workflow(self):
        with mock.patch.object(self.aws_runner, "up"), \
                mock.patch.object(self.aws_runner, "run_benchmarks", return_value=0) as run, \
                mock.patch.object(self.aws_runner, "publish_frontend") as publish:
            rc = self.aws_runner.main([
                "run", "--daplab-project", "ai-forking", "--owner", "ik2619",
                "--daplab-account-id", "123456789012", "--systems", "dolt_mysql",
            ])
        self.assertEqual(rc, 0)
        self.assertTrue(run.call_args.kwargs["deploy_site_after"], "the run still archives the site in S3")
        self.assertFalse({"publish_frontend_after", "frontend_ssh_cidr"} & run.call_args.kwargs.keys(),
                         "a run opens no SSH session to the frontend")
        publish.assert_not_called()

    def test_publish_frontend_pushes_only_data_and_closes_ssh(self):
        import subprocess

        result = self.write(self.payload(execution_profile="economic_single_vm"))
        self.aws_runner.site.assemble("alpha", self.board)
        self.cloud["instances"].append(
            {
                "InstanceId": "i-frontend",
                "State": {"Name": "running"},
                "PublicIpAddress": "198.51.100.80",
                "SecurityGroups": [{"GroupId": "sg-frontend"}],
                "Tags": [
                    {"Key": "Name", "Value": "ai-forking-ik2619-prod-frontend"},
                    {"Key": "project", "Value": "ai-forking"},
                    {"Key": "billing-tag1", "Value": "ik2619"},
                ],
            }
        )
        self.cloud["sgs"].append({"GroupId": "sg-frontend"})
        commands: list[list[str]] = []
        published: list[str] = []

        def fake_command(cmd: list[str], **_kwargs):
            commands.append(cmd)
            for argument in cmd:
                if argument.startswith("--files-from="):
                    published.extend(
                        Path(argument.removeprefix("--files-from=")).read_text().splitlines()
                    )
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.publish_frontend(
            aws=aws,
            identity=self.identity,
            ssh_cidr="203.0.113.9/32",
            board=self.board,
            runs_dir=self.runs,
            cmd_runner=fake_command,
        )

        self.assertEqual([command[0] for command in commands], ["ssh", "rsync"])
        self.assertIn("data.js", published)
        self.assertIn("macro-data.js", published)
        self.assertIn(result.relative_to(self.board).as_posix(), published)
        self.assertNotIn("index.html", published)
        self.assertFalse(any(not rule["IsEgress"] for rule in self.cloud["rules"]))
        self.assertTrue(any("authorize-security-group-ingress" in call for call in self.calls))
        self.assertTrue(any("revoke-security-group-ingress" in call for call in self.calls))

    def test_publish_frontend_closes_ssh_after_failure(self):
        import subprocess

        self.write(self.payload())
        self.aws_runner.site.assemble("alpha", self.board)
        self.cloud["instances"].append(
            {
                "InstanceId": "i-frontend",
                "State": {"Name": "running"},
                "PublicIpAddress": "198.51.100.80",
                "SecurityGroups": [{"GroupId": "sg-frontend"}],
                "Tags": [
                    {"Key": "Name", "Value": "ai-forking-ik2619-prod-frontend"},
                    {"Key": "project", "Value": "ai-forking"},
                    {"Key": "billing-tag1", "Value": "ik2619"},
                ],
            }
        )

        def fail_ssh(cmd: list[str], **_kwargs):
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="failed")

        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        with self.assertRaisesRegex(self.aws_runner.AwsError, "cannot SSH"):
            self.aws_runner.publish_frontend(
                aws=aws,
                identity=self.identity,
                ssh_cidr="203.0.113.9/32",
                board=self.board,
                runs_dir=self.runs,
                cmd_runner=fail_ssh,
            )
        self.assertFalse(any(not rule["IsEgress"] for rule in self.cloud["rules"]))

    def test_restore_keeps_earlier_results_when_a_fresh_worker_deploys(self):
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        state = self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        earlier = self.write(self.payload(execution_profile="economic_single_vm"))
        self.aws_runner.deploy_site(
            aws=aws, identity=self.identity, board=self.board, runs_dir=self.runs,
        )
        earlier.unlink()
        newer = self.write(self.payload(system="dolt_mysql", execution_profile="economic_single_vm"), system="dolt_mysql")
        self.aws_runner.restore_records(aws, self.identity, "branchbench-aws", self.board, self.runs)
        self.assertTrue(earlier.is_file())
        self.aws_runner.deploy_site(
            aws=aws, identity=self.identity, board=self.board, runs_dir=self.runs,
        )
        keys = self.cloud["bucket_objects"][state["bucket"]]
        self.assertIn(earlier.relative_to(self.board).as_posix(), keys)
        self.assertIn(newer.relative_to(self.board).as_posix(), keys)

    def test_run_rejects_a_state_instance_without_stack_ownership(self):
        import subprocess

        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )
        self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.cloud["instances"].append(
            {
                "InstanceId": "i-foreign",
                "State": {"Name": "running"},
                "InstanceType": "t3a.xlarge",
                "PublicIpAddress": "198.51.100.200",
                "Tags": [{"Key": "Project", "Value": "OtherApp"}],
            }
        )
        state = self.aws_runner.load_state(self.runs)
        state["instance_id"] = "i-foreign"
        self.aws_runner.save_state(state, self.runs)
        commands: list[list[str]] = []

        def record_command(cmd: list[str], **_kwargs):
            commands.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with self.assertRaisesRegex(self.aws_runner.AwsError, "not owned"):
            self.aws_runner.run_benchmarks(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
                cmd_runner=record_command,
            )
        self.assertEqual(commands, [])

    def test_foreign_or_untagged_bucket_is_refused(self):
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        foreign_bucket = "ai-forking-ik2619-foreign-prod-bucket"
        self.cloud["buckets"].add(foreign_bucket)
        self.cloud.setdefault("bucket_tags", {})[foreign_bucket] = [
            {"Key": "Project", "Value": "OtherApp"},
            {"Key": "Phase", "Value": "prod"},
        ]
        with self.assertRaisesRegex(self.aws_runner.AwsError, "refusing to modify or delete pre-existing S3 bucket"):
            self.aws_runner.up(
                aws=aws,
                identity=self.identity,
                stack="branchbench-aws",
                bucket=foreign_bucket,
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )
        self.assertIn(foreign_bucket, self.cloud["buckets"])

    def test_matching_bucket_tags_do_not_bypass_account_ownership(self):
        bucket = "ai-forking-ik2619-cross-account-alpha-site"
        self.cloud["buckets"].add(bucket)
        self.cloud.setdefault("bucket_owners", {})[bucket] = "999999999999"
        self.cloud.setdefault("bucket_tags", {})[bucket] = (
            self.aws_runner.resource_tags(
                "branchbench-aws",
                self.identity,
                bucket,
            )
        )
        aws = self.aws_runner.AwsCli(
            region="us-east-1",
            runner=self.fake_aws_runner,
        )

        with self.assertRaisesRegex(self.aws_runner.AwsError, "403|owner"):
            self.aws_runner.ensure_bucket(
                aws,
                "branchbench-aws",
                bucket,
                self.identity,
            )
        self.assertFalse(
            any(
                operation in call
                for call in self.calls
                for operation in (
                    "put-bucket-tagging",
                    "put-bucket-encryption",
                    "put-object",
                    "delete-objects",
                    "delete-bucket",
                )
            )
        )

        self.aws_runner.save_state(
            {
                "phase": "alpha",
                "stack": "branchbench-aws",
                "daplab_project": self.identity.project,
                "billing_tag1": self.identity.owner,
                "account_id": self.identity.account_id,
                "region": "us-east-1",
                "bucket": bucket,
            },
            self.runs,
        )
        self.calls.clear()
        result = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertFalse(result["collapsed"])
        self.assertEqual(result["unverified_buckets"], [bucket])
        self.assertIn(bucket, self.cloud["buckets"])
        self.assertFalse(any("delete-bucket" in call for call in self.calls))

    def test_pull_failure_preserves_worker_and_stdin_carries_secrets(self):
        import os
        import subprocess
        from unittest import mock

        self.write(self.payload())
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        captured_calls = []

        def failing_on_pull(cmd: list[str], **kwargs):
            captured_calls.append((cmd, kwargs))
            if len(captured_calls) == 4:
                return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="pull failed")
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with mock.patch.dict(os.environ, {"NEON_API_KEY_ORG": "super-secret-neon-key", "TIGER_SECRET_KEY": "other-system-secret"}):
            with self.assertRaisesRegex(
                self.aws_runner.AwsError,
                "failed to pull results.*dead-man shutdown remains armed",
            ):
                self.aws_runner.run_benchmarks(
                    aws=aws,
                    identity=self.identity,
                    stack="branchbench-aws",
                    preset="mini",
                    lane="macro",
                    systems="neon",
                    client_location="US East",
                    collapse_after=True,
                    board=self.board,
                    runs_dir=self.runs,
                    cmd_runner=failing_on_pull,
                )
        ssh_cmd, ssh_kwargs = captured_calls[2]
        self.assertIn("--lane macro", " ".join(ssh_cmd))
        self.assertNotIn("super-secret-neon-key", " ".join(ssh_cmd), "secret must not appear in ssh argv")
        self.assertIn("super-secret-neon-key", ssh_kwargs.get("input", ""), "secret is passed via ssh stdin")
        self.assertNotIn("other-system-secret", ssh_kwargs.get("input", ""), "other systems' secrets stay on the caller")
        self.assertTrue(
            (self.runs / "aws_state.json").exists(),
            "failed artifact download must retain state for recovery",
        )
        self.assertEqual(self.cloud["instances"][0]["State"]["Name"], "running")
        self.assertNotEqual(self.cloud["sgs"], [])
        self.assertNotEqual(self.cloud["buckets"], set())
        self.assertFalse(
            any("terminate-instances" in call for call in self.calls),
            "failed artifact download must not destroy the only artifact copy",
        )
        self.assertTrue(self.aws_runner.load_state(self.runs).get("run_started_at"))
        with self.assertRaisesRegex(self.aws_runner.AwsError, "already ran"):
            self.aws_runner.run_benchmarks(
                aws=aws,
                identity=self.identity,
                board=self.board,
                runs_dir=self.runs,
            )

    def test_head_bucket_403_fails_closed_and_partial_collapse_retains_state_and_Sync_excludes_untracked(self):
        import subprocess
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        forbidden_bucket = "ai-forking-ik2619-forbidden-bucket"
        self.cloud.setdefault("forbidden_buckets", set()).add(forbidden_bucket)
        with self.assertRaisesRegex(self.aws_runner.AwsError, "403|Forbidden"):
            self.aws_runner.up(
                aws=aws,
                identity=self.identity,
                stack="branchbench-aws",
                bucket=forbidden_bucket,
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )
        self.cloud["forbidden_buckets"].remove(forbidden_bucket)
        recovered = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertTrue(recovered["collapsed"])

        # Partial collapse keeps state file and returns collapsed=False
        state = self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.cloud.setdefault("fail_delete_buckets", set()).add(state["bucket"])
        partial = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertFalse(partial["collapsed"])
        self.assertEqual(partial["remaining_bucket"], state["bucket"])
        self.assertTrue((self.runs / "aws_state.json").is_file(), "state file retained when bucket delete fails")

        # write_sync_filelist never includes untracked files, .git/config, or directories
        untracked = self.board / "untracked_secret_notes.txt"
        untracked.write_text("TOP_SECRET")
        flist = self.aws_runner.write_sync_filelist(self.runs, "branchbench-aws", self.aws_runner.ROOT)
        lines = set(flist.read_text().splitlines())
        self.assertNotIn(".git/config", lines)
        self.assertNotIn(".git/refs", lines)
        self.assertNotIn(".git/objects", lines)
        self.assertFalse(any("untracked_secret_notes.txt" in ln for ln in lines))
        self.assertTrue(all((self.aws_runner.ROOT / ln).is_file() for ln in lines))

        # _classify_head_bucket fails closed on empty stderr, network error (rc=255), or bucket named *404* with 403
        for bad_rc, bad_err in ((2, ""), (255, "Could not connect to the endpoint URL: https://s3.us-east-1.amazonaws.com/not-found")):
            bad_aws = self.aws_runner.AwsCli(
                region="us-east-1",
                runner=lambda c, r=bad_rc, e=bad_err, **_kw: subprocess.CompletedProcess(c, r, stdout="", stderr=e),
            )
            with self.assertRaises(self.aws_runner.AwsError):
                self.aws_runner._classify_head_bucket(
                    bad_aws,
                    "my-404-bucket",
                    self.identity.account_id,
                )

        # Custom bucket name (not starting with stack prefix) is still discovered by tags when state file is missing
        self.cloud["fail_delete_buckets"].clear()
        custom_bucket = "ai-forking-ik2619-custom-alpha-site-bucket"
        self.cloud["buckets"].add(custom_bucket)
        self.cloud.setdefault("bucket_tags", {})[custom_bucket] = [
            {"Key": "project", "Value": "ai-forking"},
            {"Key": "billing-tag1", "Value": "ik2619"},
            {"Key": "Project", "Value": "BranchBenchLeaderboard"},
            {"Key": "Phase", "Value": "alpha"},
            {"Key": "Stack", "Value": "branchbench-aws"},
        ]
        (self.runs / "aws_state.json").unlink(missing_ok=True)
        col_all = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertTrue(col_all["collapsed"])
        self.assertIn(custom_bucket, col_all["deleted_buckets"])
        self.assertEqual(self.cloud["buckets"], set())

    def test_sync_git_index_reconstruction_elf_check_and_bucket_tag_fail_closed(self):
        import subprocess

        # 1. Real temp git repo: write_sync_filelist + rsync --files-from + reconstruct_synced_git_index leaves clean git status
        src_repo = self.board / "src_repo"
        dst_repo = self.board / "dst_repo"
        for rel in (
            "leaderboard/x.py",
            "leaderboard/mock/x.json",
            "pyproject.toml",
            "uv.lock",
        ):
            p = src_repo / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text("# tracked\n")
        subprocess.run(["git", "init", str(src_repo)], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(src_repo), "config", "user.email", "test@example.com"], check=True)
        subprocess.run(["git", "-C", str(src_repo), "config", "user.name", "Test"], check=True)
        subprocess.run(["git", "-C", str(src_repo), "add", "."], check=True)
        subprocess.run(["git", "-C", str(src_repo), "commit", "-m", "init"], check=True, capture_output=True)
        (src_repo / "leaderboard" / "secret_untracked.txt").write_text("do not sync")
        stale_dataset = src_repo / "leaderboard" / "data" / "tpcc_10w.sql"
        stale_dataset.parent.mkdir()
        stale_dataset.write_text("do not sync")

        flist = self.aws_runner.write_sync_filelist(self.runs, "branchbench-aws", src_repo)
        self.assertNotIn("leaderboard/data/tpcc_10w.sql", flist.read_text().splitlines())
        dst_repo.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            ["rsync", "-a", f"--files-from={flist}", f"{src_repo}/", f"{dst_repo}/"],
            check=True,
        )
        self.assertFalse((dst_repo / ".git" / "index").exists(), "index is reconstructed on the destination, not copied")
        self.assertFalse((dst_repo / "leaderboard" / "data" / "tpcc_10w.sql").exists())
        self.aws_runner.reconstruct_synced_git_index(dst_repo)
        self.assertTrue((dst_repo / ".git" / "index").is_file())
        st = subprocess.run(
            [
                "git",
                "-C",
                str(dst_repo),
                "status",
                "--porcelain",
                "--",
                "leaderboard",
                "pyproject.toml",
                "uv.lock",
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(st.stdout.strip(), "")

        # 2. aws_runner.py stays database-agnostic (strict OCP: every DB setup lives in its engine PR)
        aws_runner_src = (BOARD / "aws_runner.py").read_text(encoding="utf-8")
        userdata = self.aws_runner.bootstrap_user_data()
        for forbidden in (
            "matrixone",
            "seekdb",
            "chronos",
            "postgresql-18",
            "mysql-client",
            "MO_ARCHIVE_URL",
            "SEEKDB_ARCHIVE_URL",
            "CHRONOS_PIP_SPEC",
            "--extra chronos",
        ):
            self.assertNotIn(forbidden, aws_runner_src, f"aws_runner.py must not know about {forbidden!r}")
            self.assertNotIn(forbidden, userdata, f"bootstrap_user_data must not know about {forbidden!r}")
        self.assertIn("/sbin/shutdown -P +780", userdata)
        self.assertIn("postgresql-client", userdata)

        # 3. A fresh worker accepts a staged checkout only when the target is absent.
        fake_home = self.board / "fake_home"
        fake_home.mkdir()
        old_repo = fake_home / "BranchBench2-Leaderboard"
        old_repo.mkdir()
        staged_repo = fake_home / "BranchBench2-Leaderboard.sync.t1"
        shutil.copytree(dst_repo, staged_repo)
        command = self.aws_runner.build_activate_sync_script("~/BranchBench2-Leaderboard.sync.t1")
        env = {**os.environ, "HOME": str(fake_home)}
        blocked = subprocess.run(["bash", "-c", command], env=env, capture_output=True, text=True)
        self.assertNotEqual(blocked.returncode, 0)
        self.assertTrue(staged_repo.is_dir(), "a failed activation retains the staged checkout")
        shutil.rmtree(old_repo)
        activated = subprocess.run(["bash", "-c", command], env=env, capture_output=True, text=True)
        self.assertEqual(activated.returncode, 0, activated.stderr)
        self.assertTrue((old_repo / "leaderboard" / "x.py").is_file())
        self.assertFalse(staged_repo.exists())

        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        with self.assertRaisesRegex(self.aws_runner.AwsError, "paper_separated_vms|economic"):
            self.aws_runner.run_benchmarks(
                aws=aws,
                identity=self.identity,
                stack="branchbench-aws",
                preset="full",
                profile_mode="paper",
                board=self.board,
                runs_dir=self.runs,
            )

        # An invalid paper microbenchmark record is excluded without replacing a valid cohort.
        self.write({**self.payload(), "execution_profile": "economic_single_vm"}, day_dir="20260930")
        self.write(
            self.payload(
                date="2026-10-01",
                run_id="bb_11111111",
                execution_profile="typo_profile",
            ),
            day_dir="20261001",
        )
        entries, excluded = verbs.build_verbs(self.board)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["execution_profile"], "economic_single_vm")
        self.assertEqual(len(excluded), 1)

        # 4. Bucket tag inspection failure (get-bucket-tagging rc=1) causes collapse to report collapsed=False
        self.aws_runner.state_file_path(self.runs).unlink(missing_ok=True)
        unreadable_bucket = "ai-forking-ik2619-unreadable-tags"
        self.cloud["buckets"].add(unreadable_bucket)
        self.cloud.get("bucket_tags", {}).pop(unreadable_bucket, None)
        col = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertFalse(col["collapsed"], "unreadable bucket tags must fail closed during collapse")
        self.assertIn(unreadable_bucket, col["remaining_buckets"])

    def test_up_supports_custom_instance_type_without_t_family_credits(self):
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        state = self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            instance_type="c8i.4xlarge",
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.assertEqual(state["instance_type"], "c8i.4xlarge")
        self.assertEqual(state["machine"], "aws-alpha-c8i.4xlarge-us-east-1")
        run_call = next(c for c in self.calls if "run-instances" in c)
        self.assertIn("c8i.4xlarge", run_call)
        self.assertNotIn("--credit-specification", run_call)
        with self.assertRaisesRegex(self.aws_runner.AwsError, "invalid --instance-type"):
            self.aws_runner.validate_instance_type("bad instance!")

    def test_run_parallel_dry_run_and_live_fanout_with_isolated_teardown(self):
        import io
        import subprocess
        import threading
        from contextlib import redirect_stdout

        # 1. Dry-run prints one parallel plan sharing one machine label and isolated child stacks.
        dry_aws = self.aws_runner.AwsCli(region="us-east-1", dry_run=True, runner=self.fake_aws_runner)
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = self.aws_runner.run_parallel(
                aws=dry_aws,
                identity=self.identity,
                stack="branchbench-aws",
                instance_type="c8i.4xlarge",
                preset="full",
                macro_mode="both",
                systems="dolt_mysql,dolt",
                max_parallel=4,
                board=self.board,
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )
        self.assertEqual(rc, 0)
        plan = json.loads(buf.getvalue())
        self.assertEqual(plan["action"], "run-parallel")
        self.assertEqual(plan["instance_type"], "c8i.4xlarge")
        self.assertEqual(plan["machine"], "aws-alpha-c8i.4xlarge-us-east-1")
        self.assertEqual(plan["max_parallel"], 2)
        self.assertEqual(
            plan["workers"],
            [
                {"system": "dolt_mysql", "stack": "branchbench-aws-dolt-mysql", "machine": "aws-alpha-c8i.4xlarge-us-east-1"},
                {"system": "dolt", "stack": "branchbench-aws-dolt", "machine": "aws-alpha-c8i.4xlarge-us-east-1"},
            ],
        )

        # 2. Live parallel run overlaps both workers, scopes rsync per system, restores/deploys once, and tears down both.
        lock = threading.Lock()
        barrier = threading.Barrier(2, timeout=5.0)
        worker_systems: list[str] = []
        pull_cmds: list[list[str]] = []

        def thread_safe_aws(cmd: list[str], **kwargs):
            with lock:
                return self.fake_aws_runner(cmd, **kwargs)

        def fake_cmd(cmd: list[str], **_kwargs):
            if cmd[0] == "ssh" and "aws_worker.sh" in cmd[-1]:
                # Both workers must reach the remote execution step concurrently.
                barrier.wait()
                for token in ("dolt_mysql", "dolt"):
                    if f"--systems {token}" in cmd[-1]:
                        with lock:
                            worker_systems.append(token)
                        break
            elif cmd[0] == "rsync" and any(arg.endswith(":~/BranchBench2-Leaderboard/leaderboard/") for arg in cmd):
                with lock:
                    pull_cmds.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        live_aws = self.aws_runner.AwsCli(region="us-east-1", runner=thread_safe_aws)
        self.write(self.payload(system="dolt"), system="dolt")
        rc = self.aws_runner.run_parallel(
            aws=live_aws,
            identity=self.identity,
            stack="branchbench-aws",
            instance_type="c8i.4xlarge",
            preset="full",
            macro_mode="both",
            systems="dolt_mysql,dolt",
            max_parallel=2,
            board=self.board,
            runs_dir=self.runs,
            cmd_runner=fake_cmd,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.assertEqual(rc, 0)
        self.assertEqual(sorted(worker_systems), ["dolt", "dolt_mysql"])
        # Exactly one S3 bucket (the parent stack's), zero leaked instances/SGs/keys, and scoped per-system pulls.
        self.assertEqual(len(self.cloud["buckets"]), 1)
        self.assertEqual(len(self.cloud["instances"]), 2)
        self.assertTrue(all(inst["State"]["Name"] == "terminated" for inst in self.cloud["instances"]))
        self.assertEqual(self.cloud["sgs"], [])
        self.assertEqual(self.cloud["keys"], [])
        self.assertEqual(len(pull_cmds), 2)
        self.assertTrue(any("--include=/dolt_mysql/verbs/***" in c for c in pull_cmds))
        self.assertTrue(any("--include=/dolt/verbs/***" in c for c in pull_cmds))
        self.assertFalse(self.aws_runner.state_file_path(self.runs, "branchbench-aws-dolt").exists())
        self.assertFalse(self.aws_runner.state_file_path(self.runs, "branchbench-aws-dolt-mysql").exists())
        parent_state = self.aws_runner.load_state(self.runs, "branchbench-aws")
        self.assertNotIn("parallel_stacks", parent_state)

        # 3. Parent collapse cleans up any interrupted parallel child stacks recorded in parent state.
        self.aws_runner.up(
            aws=live_aws,
            identity=self.identity,
            stack="branchbench-aws-dolt",
            instance_type="c8i.4xlarge",
            no_bucket=True,
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        parent_state["parallel_stacks"] = ["branchbench-aws-dolt"]
        self.aws_runner.save_state(parent_state, self.runs, "branchbench-aws")
        col = self.aws_runner.collapse(
            aws=live_aws,
            identity=self.identity,
            stack="branchbench-aws",
            keep_bucket=True,
            keep_local_site=True,
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertTrue(col["collapsed"])
        self.assertEqual(col["collapsed_parallel_stacks"], ["branchbench-aws-dolt"])
        self.assertTrue(all(inst["State"]["Name"] == "terminated" for inst in self.cloud["instances"]))
        self.assertFalse(self.aws_runner.state_file_path(self.runs, "branchbench-aws-dolt").exists())

    def test_up_attaches_dedicated_gp3_data_volume_and_validates_data_gb(self):
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        state = self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            instance_type="c8i.4xlarge",
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.assertEqual(state["data_gb"], 500)
        run_call = next(c for c in self.calls if "run-instances" in c)
        bdm = json.loads(run_call[run_call.index("--block-device-mappings") + 1])
        self.assertEqual([dev["DeviceName"] for dev in bdm], ["/dev/sda1", "/dev/sdf"])
        self.assertEqual(bdm[1]["Ebs"]["VolumeSize"], 500)
        self.assertEqual(bdm[1]["Ebs"]["VolumeType"], "gp3")
        self.assertTrue(bdm[1]["Ebs"]["DeleteOnTermination"])
        self.assertTrue(bdm[1]["Ebs"]["Encrypted"])

        # data_gb=0 attaches only the root volume (loopback fallback).
        self.calls.clear()
        self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws-noda",
            data_gb=0,
            no_bucket=True,
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        run_call_0 = next(c for c in self.calls if "run-instances" in c)
        bdm_0 = json.loads(run_call_0[run_call_0.index("--block-device-mappings") + 1])
        self.assertEqual([dev["DeviceName"] for dev in bdm_0], ["/dev/sda1"])

        for bad in (32, -1, True):
            with self.assertRaisesRegex(self.aws_runner.AwsError, "--data-gb"):
                self.aws_runner.validate_data_gb(bad)

    def test_status_aggregates_parallel_child_stacks_and_up_refuses_overwrite(self):
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws-dolt",
            instance_type="c8i.4xlarge",
            no_bucket=True,
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.aws_runner.save_state(
            {
                "phase": "alpha",
                "stack": "branchbench-aws",
                "daplab_project": self.identity.project,
                "billing_tag1": self.identity.owner,
                "region": "us-east-1",
                "account_id": self.identity.account_id,
                "parallel_stacks": ["branchbench-aws-dolt"],
            },
            self.runs,
            "branchbench-aws",
        )
        report = self.aws_runner.status(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertFalse(report["collapsed"])
        self.assertEqual(report["parallel_stacks"], ["branchbench-aws-dolt"])
        self.assertEqual(len(report["instances"]), 1)
        self.assertEqual(len(report["volumes"]), 1)
        self.assertEqual(len(report["security_groups"]), 1)
        self.assertEqual(len(report["key_pairs"]), 1)

        with self.assertRaisesRegex(self.aws_runner.AwsError, "active parallel child stack"):
            self.aws_runner.up(
                aws=aws,
                identity=self.identity,
                stack="branchbench-aws",
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )
        with self.assertRaisesRegex(self.aws_runner.AwsError, "active parallel child stack"):
            self.aws_runner.run_parallel(
                aws=aws,
                identity=self.identity,
                stack="branchbench-aws",
                systems="dolt_mysql,file_copy",
                max_parallel=2,
                board=self.board,
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )

    def test_run_parallel_retains_worker_on_pull_failure_and_adds_ssh_keepalives(self):
        import subprocess
        import threading

        lock = threading.Lock()
        ssh_cmds: list[list[str]] = []

        def thread_safe_aws(cmd: list[str], **kwargs):
            with lock:
                return self.fake_aws_runner(cmd, **kwargs)

        def fake_cmd(cmd: list[str], **_kwargs):
            if cmd[0] == "ssh":
                with lock:
                    ssh_cmds.append(cmd)
            if (
                cmd[0] == "rsync"
                and any(arg.endswith(":~/BranchBench2-Leaderboard/leaderboard/") for arg in cmd)
                and "--include=/dolt/verbs/***" in cmd
            ):
                return subprocess.CompletedProcess(cmd, 255, stdout="", stderr="connection dropped")
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        live_aws = self.aws_runner.AwsCli(region="us-east-1", runner=thread_safe_aws)
        rc = self.aws_runner.run_parallel(
            aws=live_aws,
            identity=self.identity,
            stack="branchbench-aws",
            instance_type="c8i.4xlarge",
            preset="full",
            systems="dolt_mysql,dolt",
            max_parallel=2,
            board=self.board,
            runs_dir=self.runs,
            cmd_runner=fake_cmd,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.assertEqual(rc, 1)
        self.assertTrue(ssh_cmds)
        for cmd in ssh_cmds:
            self.assertIn("ServerAliveInterval=30", cmd)
            self.assertIn("ServerAliveCountMax=6", cmd)
        # dolt_mysql succeeded and collapsed; dolt pull failed and its worker was retained for recovery.
        self.assertFalse(self.aws_runner.state_file_path(self.runs, "branchbench-aws-dolt-mysql").exists())
        self.assertTrue(self.aws_runner.state_file_path(self.runs, "branchbench-aws-dolt").exists())
        parent_state = self.aws_runner.load_state(self.runs, "branchbench-aws")
        self.assertEqual(parent_state.get("parallel_stacks"), ["branchbench-aws-dolt"])
        running = [i for i in self.cloud["instances"] if i["State"]["Name"] == "running"]
        self.assertEqual(len(running), 1)
        status = self.aws_runner.status(
            aws=live_aws,
            identity=self.identity,
            stack="branchbench-aws",
            board=self.board,
            runs_dir=self.runs,
        )
        self.assertEqual(len(status["instances"]), 1)
        self.assertFalse(status["collapsed"])

    def test_run_parallel_collapses_child_stacks_on_keyboard_interrupt(self):
        import subprocess
        import threading

        lock = threading.Lock()
        started = threading.Event()

        def thread_safe_aws(cmd: list[str], **kwargs):
            with lock:
                return self.fake_aws_runner(cmd, **kwargs)

        def fake_cmd(cmd: list[str], **_kwargs):
            if cmd[0] == "ssh" and "aws_worker.sh" in cmd[-1]:
                started.set()
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        def interrupting_as_completed(futures):
            started.wait(timeout=5.0)
            raise KeyboardInterrupt

        live_aws = self.aws_runner.AwsCli(region="us-east-1", runner=thread_safe_aws)
        with mock.patch.object(self.aws_runner, "as_completed", side_effect=interrupting_as_completed):
            with self.assertRaises(KeyboardInterrupt):
                self.aws_runner.run_parallel(
                    aws=live_aws,
                    identity=self.identity,
                    stack="branchbench-aws",
                    instance_type="c8i.4xlarge",
                    preset="mini",
                    systems="dolt_mysql,dolt",
                    max_parallel=2,
                    board=self.board,
                    runs_dir=self.runs,
                    cmd_runner=fake_cmd,
                    http_getter=lambda _url: "203.0.113.9",
                )
        self.assertTrue(all(inst["State"]["Name"] == "terminated" for inst in self.cloud["instances"]))
        self.assertEqual(self.cloud["sgs"], [])
        self.assertEqual(self.cloud["keys"], [])
        parent_state = self.aws_runner.load_state(self.runs, "branchbench-aws")
        self.assertNotIn("parallel_stacks", parent_state)

    def test_single_worker_run_collapses_on_keyboard_interrupt(self):
        import subprocess

        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="branchbench-aws",
            no_bucket=True,
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )

        def interrupting_cmd(cmd: list[str], **_kwargs):
            if cmd[0] == "ssh" and "aws_worker.sh" in cmd[-1]:
                raise KeyboardInterrupt
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with self.assertRaises(KeyboardInterrupt):
            self.aws_runner.run_benchmarks(
                aws=aws,
                identity=self.identity,
                stack="branchbench-aws",
                systems="dolt",
                collapse_after=True,
                deploy_site_after=False,
                board=self.board,
                runs_dir=self.runs,
                cmd_runner=interrupting_cmd,
            )
        self.assertTrue(all(inst["State"]["Name"] == "terminated" for inst in self.cloud["instances"]))
        self.assertEqual(self.cloud["sgs"], [])
        self.assertEqual(self.cloud["keys"], [])

    def test_prod_phase_tags_and_isolates_from_alpha(self):
        aws = self.aws_runner.AwsCli(region="us-east-1", runner=self.fake_aws_runner)
        state = self.aws_runner.up(
            aws=aws,
            identity=self.identity,
            stack="prod-worker-dolt",
            phase="prod",
            instance_type="c8i.4xlarge",
            no_bucket=True,
            runs_dir=self.runs,
            http_getter=lambda _url: "203.0.113.9",
        )
        self.assertEqual(state["phase"], "prod")
        self.assertEqual(state["machine"], "aws-prod-c8i.4xlarge-us-east-1")
        inst_tags = {tag["Key"]: tag["Value"] for tag in self.cloud["instances"][0]["Tags"]}
        self.assertEqual(inst_tags["Phase"], "prod")
        # Alpha status ignores prod-tagged resources even on the same stack name.
        alpha_view = self.aws_runner.status(
            aws=aws,
            identity=self.identity,
            stack="prod-worker-dolt",
            phase="alpha",
            runs_dir=self.runs,
        )
        self.assertEqual(alpha_view["instances"], [])
        self.assertEqual(alpha_view["unverified_resources"], [{"type": "instance", "id": state["instance_id"]},
                                                              {"type": "security_group", "id": state["security_group_id"]},
                                                              {"type": "key_pair", "id": state["key_name"]}])
        # Wrong-phase up and collapse refuse before mutating local state or preview files.
        with self.assertRaisesRegex(self.aws_runner.AwsError, "belongs to phase 'prod', not 'alpha'"):
            self.aws_runner.up(
                aws=aws,
                identity=self.identity,
                stack="prod-worker-dolt",
                phase="alpha",
                instance_type="t3a.xlarge",
                no_bucket=True,
                runs_dir=self.runs,
                http_getter=lambda _url: "203.0.113.9",
            )
        with self.assertRaisesRegex(self.aws_runner.AwsError, "belongs to phase 'prod', not 'alpha'"):
            self.aws_runner.collapse(
                aws=aws,
                identity=self.identity,
                stack="prod-worker-dolt",
                phase="alpha",
                keep_bucket=True,
                keep_local_site=False,
                runs_dir=self.runs,
            )
        self.assertEqual(self.aws_runner.load_state(self.runs, "prod-worker-dolt")["phase"], "prod")
        collapsed = self.aws_runner.collapse(
            aws=aws,
            identity=self.identity,
            stack="prod-worker-dolt",
            phase="prod",
            keep_bucket=True,
            keep_local_site=True,
            runs_dir=self.runs,
        )
        self.assertTrue(collapsed["collapsed"])
        self.assertEqual(collapsed["phase"], "prod")
        self.assertEqual(self.cloud["sgs"], [])
        self.assertEqual(self.cloud["keys"], [])


if __name__ == "__main__":
    unittest.main()
