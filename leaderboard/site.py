"""Assemble the BranchBench2 static site into leaderboard/.site/<phase>.

From the repository root:
    python -m leaderboard.site                  # production: only publish.json's official records
    python -m leaderboard.site --phase alpha    # DAPLab AWS staging: all validated runs, no wizard
    python -m leaderboard.site --phase local    # development: everything the builders find here
    python -m leaderboard.site --board <dir>    # rehearse a release from a board copy with its own publish.json
    LEADERBOARD_PHASE=alpha python -m leaderboard.site
    python -m leaderboard.site --phase alpha --ui-only <dir> --revision <commit>
                                                # the deployed UI files alone: no index, no record

The phase is website configuration, never measurement provenance: it decides which
records the generated site carries, and nothing a browser sends can change it.

prod carries only the microbenchmark records and Full campaigns named in
     publish.json. It contains no generated examples or local launcher.
alpha carries every validated non-local (AWS/worker) microbenchmark record
      and macro campaign on disk, including mini smoke campaigns, and omits local
      single-host development runs.
local carries the same validated records plus the local launcher.
local also carries the validated data-operation records. That extension lane is
not in publish.json, and the Alpha worker does not transport its records yet, so
prod and alpha carry none of them. local also lists the imported engine runs of
leaderboard/archive/ in a table of their own; they are historical evidence, not
leaderboard records.

All phases use the same page and the same ingestion; this module only selects and
copies. Output goes only to <board>/.site/<phase>: it is prepared in a staging
directory next to it and swapped in whole, so a failed build leaves the previous
output in place, and no symlink is ever followed on the way in or out.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

from leaderboard import build_macro, dataops as dataops_lane, imported, verbs as verbs_lane
from leaderboard.connector import system_catalog
from leaderboard.validation import BOARD
from leaderboard.validate_macro import MACRO_SUITE, OUTCOMES, SCENARIOS, VERBS

PHASES = ("prod", "alpha", "local")
SITE = BOARD / ".site"
# Classic bundles keep direct file previews independent of an HTTP server.
SCRIPTS = ("js/leaderboard.js",)
VENDOR_ASSETS = ("vendor-LICENSE.txt",)
FONTS = (
    *(f"fonts/fira-sans-{face}-latin.woff2" for face in ("400", "500", "600", "condensed-400", "condensed-600")),
    "fonts/FiraSans-OFL.txt",
)
PAGES = {
    "prod": ("index.html", "styles.css", *SCRIPTS, *FONTS, *VENDOR_ASSETS),
    "alpha": ("index.html", "styles.css", *SCRIPTS, *FONTS, *VENDOR_ASSETS),
    "local": ("index.html", "run.html", "js/wizard.js", "styles.css", *SCRIPTS, *FONTS, *VENDOR_ASSETS),
}
MACRO_RE = re.compile(r"[a-z0-9_]+/macro/\d{8}/campaign_[0-9a-f]{8}\.json")
VERBS_RE = verbs_lane.VERBS_RE


class SiteError(ValueError):
    """The site cannot be assembled as asked; the message says what to change."""


def phase(value: str | None = None, env: dict = os.environ) -> str:
    """The phase from the CLI value, else $LEADERBOARD_PHASE, else prod."""
    chosen = value or env.get("LEADERBOARD_PHASE") or "prod"
    if chosen not in PHASES:
        raise SiteError(f"LEADERBOARD_PHASE (or --phase) must be prod, alpha or local, not {chosen!r}: "
                        "prod publishes only the official records in leaderboard/publish.json; "
                        "alpha stages every validated run on this machine without the local wizard; "
                        "local builds the development preview from everything on this machine")
    return chosen


def verbs_grid() -> list[dict]:
    """The browser's 21-axis branch condition grid, read from the pinned benchmark engine."""
    return [
        {"verb": axis.verb, "name": axis.name, "label": axis.label, "values": list(axis.values)}
        for axis in verbs_lane.PAPER_AXES
    ]


def plain_file(board: Path, rel: str) -> Path:
    """<board>/<rel> as a regular file reached without any symlink below the board."""
    path = board / rel
    for part in [path, *path.parents]:
        if part == board:
            break
        if part.is_symlink():
            raise SiteError(f"{rel}: {part.relative_to(board)} is a symlink; only regular files under {board} are used")
    if not path.is_file() or path.resolve() != board / rel:
        raise SiteError(f"{rel}: not a regular file under {board}")
    return path


ASSET_RE = re.compile(r'(src|href)="(js/[a-z]+\.js|styles\.css)"')


def stamped(board: Path, html: str) -> str:
    """Each script and stylesheet URL carries a digest of its content, so a browser that
    cached the old file fetches the new one along with the new page."""
    def stamp(match: re.Match) -> str:
        digest = hashlib.sha256(plain_file(board, match.group(2)).read_bytes()).hexdigest()[:8]
        return f'{match.group(1)}="{match.group(2)}?v={digest}"'
    return ASSET_RE.sub(stamp, html)


REVISION_RE = re.compile(r"[0-9a-f]{7,40}")


def write_ui(phase: str, out: Path, revision: str, board: Path = BOARD) -> Path:
    """Write only the UI files of a phase into the new directory ``out``: pages, scripts,
    styles and fonts, never an index or a record. Each script and stylesheet URL carries
    the deployed commit, so a browser fetches the files of that deployment."""
    if phase not in PHASES:
        raise SiteError(f"unknown phase {phase!r}")
    if not REVISION_RE.fullmatch(revision):
        raise SiteError(f"--revision must be a git commit, not {revision!r}")
    if out.is_symlink() or out.exists():
        raise SiteError(f"{out} exists; the UI files are written to a new directory")
    board = board.resolve()
    out.mkdir(parents=True)
    for rel in PAGES[phase]:
        (out / rel).parent.mkdir(parents=True, exist_ok=True)
        if rel.endswith(".html"):
            html = plain_file(board, rel).read_text()
            (out / rel).write_text(ASSET_RE.sub(lambda m: f'{m.group(1)}="{m.group(2)}?v={revision}"', html))
        else:
            shutil.copyfile(plain_file(board, rel), out / rel)
    return out


def write_indexes(
    target: Path,
    *,
    phase: str,
    systems: dict[str, dict],
    verbs: list[dict],
    verbs_excluded: list[dict],
    campaigns: list[dict],
    macro_excluded: list[dict],
    dataops: list[dict] = (),
    dataops_excluded: list[dict] = (),
    archive: list[dict] = (),
) -> None:
    """Write data.js and macro-data.js, the two indexes the page loads, into ``target``."""
    macro_suite = {"suite": MACRO_SUITE, "scenarios": SCENARIOS, "outcomes": list(OUTCOMES), "verbs": list(VERBS)}
    js = lambda pairs: "".join(f"const {name} = {json.dumps(value, indent=1)};\n" for name, value in pairs)
    (target / "data.js").write_text(
        js((
            ("site", {"phase": phase}),
            ("systems", systems),
            ("verbs", verbs),
            ("verbsGrid", verbs_grid()),
            ("verbsExcluded", verbs_excluded),
            ("dataOps", list(dataops)),
            ("dataOpsExcluded", list(dataops_excluded)),
        ))
    )
    (target / "macro-data.js").write_text(js((
        ("macroSuite", macro_suite),
        ("macroCampaigns", campaigns),
        ("macroExcluded", macro_excluded),
        ("macroArchive", list(archive)),
    )))


def read_json(board: Path, rel: str, what: str) -> dict:
    path = plain_file(board, rel)
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError) as e:
        raise SiteError(f"{rel}: cannot read the {what} as JSON: {e}") from None
    if not isinstance(data, dict):
        raise SiteError(f"{rel}: the {what} must be a JSON object")
    return data


def read_manifest(board: Path) -> dict[str, list[str]]:
    """Read exact paths of official microbenchmark and macro records."""
    data = read_json(board, "publish.json", "publication manifest")
    if set(data) != {"verbs", "macro"} or not all(
        isinstance(v, list) and all(isinstance(s, str) for s in v) for v in data.values()
    ):
        raise SiteError("publish.json must be an object with lists of strings for verbs and macro")
    for kind, pattern, shape in (("macro", MACRO_RE, "<system>/macro/<YYYYMMDD>/campaign_<id>.json"),
                                 ("verbs", VERBS_RE, "<system>/verbs/<YYYYMMDD>/bb_<id>.json")):
        for entry in data[kind]:
            if not pattern.fullmatch(entry):
                raise SiteError(f"publish.json: {kind} entry {entry!r} is not a relative {shape} path")
        if len(set(data[kind])) != len(data[kind]):
            raise SiteError(f"publish.json: {kind} lists a record twice")
    return data


def published_verbs(board: Path, manifest: dict[str, list[str]]) -> tuple[list[dict], list[dict]]:
    selected = list(manifest.get("verbs", []))
    for rel in selected:
        plain_file(board, rel)
    for rel in selected:
        if problems := verbs_lane.validate_verbs(board / rel, board):
            raise SiteError(f"{rel}: invalid: {'; '.join(problems)}; an invalid verbs record is never published")
    if not selected:
        return [], []
    entries, excluded = verbs_lane.build_verbs(board, sources=set(selected))
    for field in ("commit", "lock_sha256", "python", "engine_commit"):
        if len({e.get(field) for e in entries}) > 1:
            raise SiteError(f"publish.json: verbs records mix different {field} values; official verbs results must share one revision and runtime")
    if len({e.get("execution_profile", "local_single_host") for e in entries}) > 1:
        raise SiteError(
            "publish.json: verbs records mix different execution_profile values; official verbs results must share one execution profile"
        )
    if len({entry["machine"] for entry in entries if entry.get("hosted") == "no"}) > 1:
        raise SiteError(
            "publish.json: self-hosted verbs records mix different machine labels; official self-hosted verbs results must share one machine"
        )
    return entries, excluded


def published_macro(board: Path, manifest: dict[str, list[str]]) -> tuple[list[dict], list[dict]]:
    """Build the selected Full campaign records and reject invalid selections."""
    for rel in manifest["macro"]:
        plain_file(board, rel)
    campaigns, macro_excluded = build_macro.build(board, sources=set(manifest["macro"]))
    records = {c["source"]: c for c in campaigns}
    macro = []
    for rel in manifest["macro"]:
        if rel not in records:
            reason = next((x["reason"] for x in macro_excluded if x["source"] == rel), "no valid campaign record")
            raise SiteError(f"{rel}: {reason}; a campaign that fails validation is never published")
        if records[rel]["preset"] != "full":
            raise SiteError(f"{rel}: a {records[rel]['preset']} campaign stays on the machine that ran it and is never published")
        macro.append(records[rel])
    # Simulation-enabled and native-only campaigns are two comparison groups of one release:
    # each mode holds one group, and both modes share one revision, runtime and machine.
    self_hosted = [c for c in macro if c.get("hosted") == "no"]
    for native_only in (False, True):
        if len({c["group"] for c in self_hosted if c["native_only"] is native_only}) > 1:
            raise SiteError("publish.json: macro campaigns mix different comparison groups; official macro campaigns of one mode must share one comparison group")
    for field in ("commit", "lock_sha256", "python", "platform", "machine", "execution_profile", "engine_commit"):
        if len({c.get(field) for c in self_hosted}) > 1:
            raise SiteError(f"publish.json: macro campaigns mix different {field} values; both modes of an official release must share one revision, runtime and machine")
    # One machine label on different hardware is not one machine.
    if len({json.dumps(build_macro.host_identity(c["environment"]), sort_keys=True) for c in self_hosted}) > 1:
        raise SiteError("publish.json: macro campaigns mix different hardware under one machine label; both modes of an official release must share one host")
    return macro, []


def _has_sensitive_reason(item: dict) -> bool:
    reason = str(item.get("reason") or "").lower()
    return "credential" in reason or "secret" in reason


def raw_files(
    campaigns: list[dict],
    macro_excluded: list[dict],
    phase: str,
    verbs_entries: list[dict] = (),
    verbs_excluded: list[dict] = (),
    dataops_entries: list[dict] = (),
    dataops_excluded: list[dict] = (),
) -> set[str]:
    """The record files the page links to: in prod and alpha only validated records,
    in local also excluded files not rejected for credentials or secrets."""
    files = (
        {c["source"] for c in campaigns}
        | {v["source"] for v in verbs_entries}
        | {d["source"] for d in dataops_entries}
    )
    files |= {a["source"] for c in campaigns for a in c["attempts"].values() if a.get("source")}
    if phase == "local":
        files |= {
            x["source"]
            for x in [*macro_excluded, *verbs_excluded, *dataops_excluded]
            if not _has_sensitive_reason(x)
        }
    return files


def output_dir(board: Path, phase: str) -> Path:
    """<board>/.site/<phase>, refusing a site directory or target that is a symlink or not a directory."""
    site = board / ".site"
    for part in (site, site / phase):
        if part.is_symlink():
            raise SiteError(f"{part} is a symlink; the generated site is written only to a real {site} directory")
        if part.exists() and not part.is_dir():
            raise SiteError(f"{part} exists and is not a directory")
    return site / phase


def assemble(phase: str, board: Path = BOARD) -> Path:
    """Write <board>/.site/<phase> from a complete staging copy and return it. The
    previous output survives any failure; nothing outside .site is ever removed."""
    if phase not in PHASES:
        raise SiteError(f"unknown phase {phase!r}")
    board = board.resolve()
    if not board.is_dir():
        raise SiteError(f"{board} is not a directory")
    target = output_dir(board, phase)
    try:
        runnable = system_catalog(runnable=True)
    except ValueError as error:
        raise SiteError(str(error)) from None
    if phase == "prod":
        manifest = read_manifest(board)
        campaigns, macro_excluded = published_macro(board, manifest)
        verbs_entries, verbs_excluded = published_verbs(board, manifest)
        dataops_entries, dataops_excluded = ([], [])
    else:
        campaigns, macro_excluded = build_macro.build(board)
        verbs_entries, verbs_excluded = verbs_lane.build_verbs(board)
        dataops_entries, dataops_excluded = dataops_lane.build_dataops(board)
        if phase == "alpha":
            campaigns = [c for c in campaigns if c.get("execution_profile") != "local_single_host"]
            verbs_entries = [v for v in verbs_entries if v.get("execution_profile") != "local_single_host"]
            dataops_entries = [d for d in dataops_entries if d.get("execution_profile") != "local_single_host"]
    archive_runs, archive_excluded = imported.build_archive(board) if phase == "local" else ([], [])
    target.parent.mkdir(exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{phase}-", dir=target.parent))
    try:
        write_indexes(
            staging, phase=phase, systems=runnable, verbs=verbs_entries, verbs_excluded=verbs_excluded,
            campaigns=campaigns, macro_excluded=[*macro_excluded, *archive_excluded],
            dataops=dataops_entries, dataops_excluded=dataops_excluded, archive=archive_runs,
        )
        records = raw_files(campaigns, macro_excluded, phase, verbs_entries, verbs_excluded, dataops_entries, dataops_excluded)
        records |= {item["source"] for item in archive_runs}
        if phase == "local":
            records |= {item["source"] for item in archive_excluded if not _has_sensitive_reason(item)}
        extra_pages = ("architecture.html",) if phase == "local" and (board / "architecture.html").exists() else ()
        for rel in [*PAGES[phase], *extra_pages, *sorted(records)]:
            (staging / rel).parent.mkdir(parents=True, exist_ok=True)
            if rel.endswith(".html"):
                (staging / rel).write_text(stamped(board, plain_file(board, rel).read_text()))
            else:
                shutil.copyfile(plain_file(board, rel), staging / rel)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    previous = None
    if target.exists():
        previous = Path(tempfile.mkdtemp(prefix=f".old-{phase}-", dir=target.parent))  # named unlike the staging dir, so the rollback rename is distinct from the install rename
        previous.rmdir()
        target.rename(previous)
    try:
        staging.rename(target)
    except BaseException:
        if previous:
            previous.rename(target)  # the previous site returns to its path
        shutil.rmtree(staging, ignore_errors=True)
        raise
    if previous:
        shutil.rmtree(previous)
    return target


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Assemble the static leaderboard site for one phase.")
    parser.add_argument("--phase", choices=PHASES, help="prod (default), alpha or local; $LEADERBOARD_PHASE otherwise")
    parser.add_argument("--board", type=Path, default=BOARD,
                        help="board directory with the pages, the records and publish.json (default: leaderboard/); "
                             "a copy elsewhere rehearses a release without touching the official manifest")
    parser.add_argument("--ui-only", type=Path, metavar="DIR",
                        help="write only the UI files of the phase into the new directory DIR: no index and no record")
    parser.add_argument("--revision", help="with --ui-only: the deployed git commit that stamps the script and stylesheet URLs")
    args = parser.parse_args(argv)
    if bool(args.ui_only) != bool(args.revision):
        parser.error("--ui-only and --revision go together")
    try:
        chosen = phase(args.phase)
        if args.ui_only:
            print(f"{write_ui(chosen, args.ui_only, args.revision, args.board)}: {chosen} UI files at {args.revision}")
            return 0
        target = assemble(chosen, args.board)
    except SiteError as e:
        print(f"site: {e}", file=sys.stderr)
        return 2
    data = json.loads(re.search(r"^const verbs = (.*?);\n^const", (target / "data.js").read_text(), re.S | re.M).group(1))
    campaigns = (target / "macro-data.js").read_text().count('"campaign_id":')
    print(f"{target}: {chosen} site, {len(data)} microbenchmark records, {campaigns} campaigns")
    return 0


if __name__ == "__main__":
    sys.exit(main())
