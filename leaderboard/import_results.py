"""Import completed benchmark runs from the private results bucket and build the site data.

From the repository root:
    python -m leaderboard.import_results --bucket <name> --live <site url> --state <dir> --out <dir>

The BranchBench2 run-benchmarks workflow measures one system per worker. It uploads
that system's records and then writes one completed marker, last:

    runs/<run>/<attempt>/<system>/<relative-file>     one object per name in the marker
    completed/<run>/<attempt>/<system>.json           {phase, system, meta, engine_sha, files}

<run>/<attempt> is one of three things:

    <GitHub run id>/<run attempt>   a run of the run-benchmarks workflow
    legacy/<campaign id>            the records that were published before this importer existed
    manual/<batch>                  a benchmark that an operator ran on EC2 and submitted from the Mac

A batch is the 32 lowercase hexadecimal digits of a random UUID (uuid.uuid4().hex). The operator
uploads the same objects in the same order as the workflow: the records first, the marker last.
A relative file is <system>/macro/<YYYYMMDD>/{campaign,bb}_<id>.json or
<system>/verbs/<YYYYMMDD>/bb_<id>.json.

One import does three things:

1. Fetch. List every completed marker. For each marker without a receipt in the state
   directory, check its names, download its files and write the receipt last. A marker
   whose files cannot all be read gets no receipt, so the next import fetches it again.
   A run without a marker is never looked at.
2. Build. Read every fetched run from the state directory with the leaderboard's own
   validators and builders. Every record is checked against the metadata in its own
   marker, so a system the installed engine does not know is listed at once. The page
   catalog starts from the installed engine's runnable systems, which keeps the systems
   that have no measurement yet, and each measured system's marker metadata replaces or
   adds its entry. For one GitHub run and system the highest completed attempt replaces
   the lower ones. A legacy campaign and a manual batch replace nothing and are replaced
   by nothing.
3. Compare. Write data.js and macro-data.js into --out and compare them with the files
   the site serves. When they differ, --out also receives the record files the site
   does not link yet, and the caller publishes the directory.

The import never reads the checkout's own record folders and never removes a record the
site already lists: when the site lists a record that no marker holds, it stops.
"""

from __future__ import annotations

import argparse
import filecmp
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Protocol

from leaderboard import build_macro, dataops as dataops_lane, site, verbs as verbs_lane
from leaderboard.connector import system_catalog
from leaderboard.validate_macro import HEX, RUN_PHASES

COMPLETED = "completed/"
LEGACY = "legacy"
MANUAL = "manual"
SYSTEM_KEY = r"[a-z][a-z0-9_]*"
# uuid.uuid4().hex: the digit at index 12 is the version, 4, and the digit at index 16 is the variant.
BATCH = r"[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}"
MARKER_KEY_RE = re.compile(
    rf"completed/(?:(?P<run>[1-9]\d*)/(?P<attempt>[1-9]\d*)|{LEGACY}/(?P<campaign>[0-9a-f]{{8}})|{MANUAL}/(?P<batch>{BATCH}))"
    rf"/(?P<system>{SYSTEM_KEY})\.json"
)
FILE_RE = re.compile(
    rf"(?P<system>{SYSTEM_KEY})/(?:macro/\d{{8}}/(?:campaign|bb)_[0-9a-f]{{8}}|(?:verbs|dataops)/\d{{8}}/bb_[0-9a-f]{{8}})\.json"
)
MARKER_FIELDS = ("phase", "system", "meta", "engine_sha", "files")
INDEXES = ("data.js", "macro-data.js")
CONSTANT_RE = re.compile(r"const (\w+) = ")
# The site this importer feeds has always been the AWS staging page without the local wizard.
SITE_PHASE = "alpha"
AWS_TIMEOUT = 120
HTTP_TIMEOUT = 30


class ImportFailed(Exception):
    """The import cannot produce site data; the message says what to change."""


class BucketError(OSError):
    """The bucket could not be listed or an object could not be read. The next import retries."""


class MarkerRejected(ValueError):
    """A completed marker that names no importable run; the message says why."""


@dataclass(frozen=True)
class MarkerId:
    """Where one completed marker and its files sit in the bucket."""

    run: str  # a GitHub run id, "legacy" or "manual"
    attempt: str  # a GitHub run attempt, a legacy campaign id or a manual batch
    system: str

    @property
    def key(self) -> str:
        return f"{COMPLETED}{self.run}/{self.attempt}/{self.system}.json"

    @property
    def prefix(self) -> str:
        return f"runs/{self.run}/{self.attempt}/{self.system}/"

    @property
    def github(self) -> bool:
        """Whether a GitHub workflow run wrote this marker."""
        return self.run not in (LEGACY, MANUAL)

    @property
    def order(self) -> tuple[int, int, int, str, str]:
        """Legacy markers first, then GitHub runs in run and attempt order, then manual batches."""
        if self.github:
            return (1, int(self.run), int(self.attempt), "", self.system)
        return (0 if self.run == LEGACY else 2, 0, 0, self.attempt, self.system)


@dataclass(frozen=True)
class Marker:
    id: MarkerId
    phase: str
    meta: dict
    engine_sha: str
    files: tuple[str, ...]


class Bucket(Protocol):
    def keys(self, prefix: str) -> list[str]:
        """Every object key under a prefix."""

    def download(self, key: str, target: Path) -> None:
        """Write one object to a local file."""


@dataclass(frozen=True)
class S3Bucket:
    """The results bucket through the aws CLI, with the credentials the environment selects."""

    name: str

    def _aws(self, *args: str) -> str:
        try:
            result = subprocess.run(["aws", "s3api", *args], capture_output=True, text=True, timeout=AWS_TIMEOUT)
        except FileNotFoundError:
            raise ImportFailed("the aws CLI is not on PATH") from None
        except subprocess.TimeoutExpired:
            raise BucketError(f"aws s3api {args[0]} passed its {AWS_TIMEOUT} s deadline") from None
        if result.returncode:
            raise BucketError(f"aws s3api {args[0]} failed: {result.stderr.strip() or f'exit {result.returncode}'}")
        return result.stdout

    def keys(self, prefix: str) -> list[str]:
        listed = self._aws("list-objects-v2", "--bucket", self.name, "--prefix", prefix,
                           "--query", "Contents[].Key", "--output", "json")
        return json.loads(listed or "null") or []

    def download(self, key: str, target: Path) -> None:
        self._aws("get-object", "--bucket", self.name, "--key", key, str(target))


@dataclass(frozen=True)
class DirectoryBucket:
    """A local directory laid out like the bucket, for rehearsals and tests."""

    root: Path

    def keys(self, prefix: str) -> list[str]:
        if not self.root.is_dir():
            raise BucketError(f"{self.root} is not a directory")
        names = (path.relative_to(self.root).as_posix() for path in self.root.rglob("*") if path.is_file())
        return sorted(name for name in names if name.startswith(prefix))

    def download(self, key: str, target: Path) -> None:
        try:
            shutil.copyfile(self.root / key, target)
        except OSError as error:
            raise BucketError(f"cannot read {key}: {error}") from None


@dataclass(frozen=True)
class State:
    """The importer's own files: one receipt per handled marker and the files of each fetched run."""

    root: Path

    def receipt(self, marker: MarkerId) -> Path:
        return self.root / "receipts" / marker.run / marker.attempt / f"{marker.system}.json"

    def payload(self, marker: MarkerId) -> Path:
        return self.root / "payload" / marker.run / marker.attempt / marker.system


class Claim(Enum):
    NEW = "new"
    DUPLICATE = "duplicate"
    CONFLICT = "conflict"


@dataclass(frozen=True)
class Built:
    systems: dict[str, dict]
    campaigns: list[dict]
    macro_excluded: list[dict]
    verbs: list[dict]
    verbs_excluded: list[dict]
    dataops: list[dict]
    dataops_excluded: list[dict]
    evidence: dict[str, Path]  # each record path the indexes link to, and its local file


@dataclass(frozen=True)
class Outcome:
    changed: bool
    warnings: list[str]
    built: Built
    sent: list[str]  # the record paths copied into the output directory


def marker_id(key: str) -> MarkerId | None:
    """The marker a bucket key names, or None when the key is not a completed marker."""
    match = MARKER_KEY_RE.fullmatch(key)
    if not match:
        return None
    if match["campaign"]:
        return MarkerId(LEGACY, match["campaign"], match["system"])
    if match["batch"]:
        return MarkerId(MANUAL, match["batch"], match["system"])
    return MarkerId(match["run"], match["attempt"], match["system"])


def check_marker(marker: MarkerId, body: object) -> Marker:
    """The marker a decoded body describes. Every file name is checked here, before any download."""
    if not isinstance(body, dict) or any(field not in body for field in MARKER_FIELDS):
        raise MarkerRejected(f"the marker must be an object with {', '.join(MARKER_FIELDS)}")
    if body["phase"] not in RUN_PHASES:
        raise MarkerRejected(f"phase must be one of {RUN_PHASES}")
    if body["system"] != marker.system:
        raise MarkerRejected(f"system {body['system']!r} differs from the key's {marker.system!r}")
    meta = body["meta"]
    if (not isinstance(meta, dict) or not isinstance(meta.get("system"), str) or not meta["system"].strip()
            or any(meta.get(field) not in ("yes", "no") for field in ("proprietary", "hosted", "tuned"))
            or not isinstance(meta.get("tags"), list) or not all(isinstance(tag, str) for tag in meta["tags"])):
        raise MarkerRejected("meta must hold the system name, proprietary, hosted and tuned as yes or no, and a list of tags")
    if not isinstance(body["engine_sha"], str) or not HEX[40].fullmatch(body["engine_sha"]):
        raise MarkerRejected("engine_sha is not a full git SHA")
    files = body["files"]
    if not isinstance(files, list) or not files or not all(isinstance(name, str) for name in files):
        raise MarkerRejected("files must be a non-empty list of relative file names")
    if len(set(files)) != len(files):
        raise MarkerRejected("files lists a name twice")
    for name in files:
        match = FILE_RE.fullmatch(name)
        if not match or match["system"] != marker.system:
            raise MarkerRejected(f"{name!r} is not a macro, verbs or dataops record path of {marker.system}")
    return Marker(marker, body["phase"], meta, body["engine_sha"], tuple(files))


def write_receipt(state: State, marker: MarkerId, receipt: dict) -> None:
    """Record that a marker is handled. The receipt appears whole or not at all."""
    path = state.receipt(marker)
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(f".{path.name}.part")
    partial.write_text(json.dumps(receipt, indent=1))
    os.replace(partial, path)


def fetch(bucket: Bucket, state: State, marker: MarkerId) -> None:
    """Download one completed run into the state directory and write its receipt last."""
    with tempfile.TemporaryDirectory(dir=state.root, prefix=".fetch-") as scratch:
        marker_file = Path(scratch) / "marker.json"
        bucket.download(marker.key, marker_file)
        try:
            body = json.loads(marker_file.read_bytes())
            checked = check_marker(marker, body)
        except ValueError as error:  # MarkerRejected, a JSON error and a decoding error
            write_receipt(state, marker, {"status": "rejected", "reason": str(error)})
            return
        board = Path(scratch) / "board"
        for name in checked.files:
            (board / name).parent.mkdir(parents=True, exist_ok=True)
            bucket.download(marker.prefix + name, board / name)
        payload = state.payload(marker)
        if payload.exists():  # left by an import that stopped before its receipt
            shutil.rmtree(payload)
        payload.parent.mkdir(parents=True, exist_ok=True)
        board.rename(payload)
    write_receipt(state, marker, {"status": "fetched", "marker": body})


def fetch_new(bucket: Bucket, state: State) -> list[str]:
    """Fetch every completed run that has no receipt yet. Returns what could not be fetched now."""
    warnings = []
    for key in sorted(bucket.keys(COMPLETED)):
        marker = marker_id(key)
        if marker is None:
            warnings.append(f"{key}: not a completed marker key; ignored")
            continue
        if state.receipt(marker).is_file():
            continue
        try:
            fetch(bucket, state, marker)
        except BucketError as error:
            warnings.append(f"{key}: {error}; the next import retries it")
    return warnings


def receipts(state: State) -> list[tuple[MarkerId, dict]]:
    """Every receipt in the state directory, in marker order."""
    found = []
    for path in (state.root / "receipts").glob("*/*/*.json"):
        marker = marker_id(f"{COMPLETED}{path.relative_to(state.root / 'receipts').as_posix()}")
        if marker is not None:
            found.append((marker, json.loads(path.read_text())))
    return sorted(found, key=lambda item: item[0].order)


def active(markers: list[Marker]) -> list[Marker]:
    """The runs that count. A re-run of a GitHub job measures again, so for one run id and
    system only the highest completed attempt stays. A legacy marker and a manual batch each
    stand alone: two batches are two measurements, and "manual" is not a run that they share."""
    latest: dict[tuple[str, str, str], Marker] = {}
    for marker in markers:
        slot = (marker.id.run, "" if marker.id.github else marker.id.attempt, marker.id.system)
        if slot not in latest or marker.id.order > latest[slot].id.order:
            latest[slot] = marker
    return sorted(latest.values(), key=lambda marker: marker.id.order)


def claim(owners: dict[str, Path], board: Path, paths: list[str]) -> Claim:
    """Take the published paths of one record for this run. A path belongs to the first
    run that holds it: the same bytes again are a duplicate, other bytes a conflict."""
    held = [path for path in paths if path in owners]
    if any(not filecmp.cmp(owners[path], board / path, shallow=False) for path in held):
        return Claim.CONFLICT
    if len(held) == len(paths):
        return Claim.DUPLICATE
    for path in paths:
        owners.setdefault(path, board / path)
    return Claim.NEW


def marker_problems(marker: Marker, row: dict) -> list[str]:
    """Where a built row disagrees with the marker that delivered it."""
    problems = []
    if row["engine_commit"] != marker.engine_sha:
        problems.append("its engine commit differs from the completed marker's engine_sha")
    if "phase" in row and row["phase"] != marker.phase:
        problems.append("its phase differs from the completed marker's phase")
    return problems


def build(state: State) -> Built:
    """Build the page rows from every fetched run in the state directory."""
    fetched, macro_excluded, verbs_excluded, dataops_excluded = [], [], [], []
    for marker, receipt in receipts(state):
        if receipt["status"] != "fetched":
            macro_excluded.append({"system": marker.system, "source": marker.key,
                                   "reason": f"rejected completed marker: {receipt['reason']}"})
            continue
        try:
            fetched.append(check_marker(marker, receipt["marker"]))
        except MarkerRejected as error:
            macro_excluded.append({"system": marker.system, "source": marker.key, "reason": f"rejected completed marker: {error}"})
    # The installed engine only seeds the roster. Records are validated against their marker's metadata.
    systems: dict[str, dict] = dict(system_catalog(runnable=True))
    owners: dict[str, Path] = {}
    campaigns, candidates, dataops_rows = [], [], []

    def accepted(marker: Marker, board: Path, row: dict, paths: list[str], excluded: list[dict]) -> bool:
        problems = marker_problems(marker, row)
        if not problems:
            taken = claim(owners, board, paths)
            if taken is Claim.NEW:
                return True
            if taken is Claim.CONFLICT:
                problems.append("an earlier completed run already published this path with other content")
        if problems:
            excluded.append({"system": marker.id.system, "source": row["source"], "reason": "; ".join(problems)})
        return False

    for marker in active(fetched):
        board = state.payload(marker.id)
        catalog = {marker.id.system: marker.meta}
        systems[marker.id.system] = marker.meta
        rows, excluded = build_macro.build(board, systems=catalog)
        macro_excluded += excluded
        for row in rows:
            paths = [row["source"], *(attempt["source"] for attempt in row["attempts"].values())]
            if accepted(marker, board, row, paths, macro_excluded):
                campaigns.append(row)
        found, excluded = verbs_lane.verbs_candidates(board, systems=catalog)
        verbs_excluded += excluded
        candidates += [item for item in found if accepted(marker, board, item[2], [item[2]["source"]], verbs_excluded)]
        found_dataops, excluded = dataops_lane.dataops_candidates(board, systems=catalog)
        dataops_excluded += excluded
        dataops_rows += [item for item in found_dataops if accepted(marker, board, item[2], [item[2]["source"]], dataops_excluded)]
    build_macro.label_groups(campaigns)
    campaigns.sort(key=lambda campaign: campaign["source"])
    campaigns.sort(key=lambda campaign: campaign["started"], reverse=True)
    entries = verbs_lane.newest_per_slot(candidates)
    dataops_entries = dataops_lane.newest_per_slot(dataops_rows)
    by_source = lambda item: (item.get("source") or "", item["reason"])
    return Built(
        systems=dict(sorted(systems.items())),
        campaigns=campaigns,
        macro_excluded=sorted(macro_excluded, key=by_source),
        verbs=entries,
        verbs_excluded=sorted(verbs_excluded, key=by_source),
        dataops=dataops_entries,
        dataops_excluded=sorted(dataops_excluded, key=by_source),
        evidence={path: owners[path] for path in sorted(site.raw_files(campaigns, [], SITE_PHASE, entries, [], dataops_entries))},
    )


def read_live(location: str, name: str) -> bytes | None:
    """One file of the published site, or None when the site does not have it."""
    if not location.startswith(("http://", "https://")):
        path = Path(location) / name
        return path.read_bytes() if path.is_file() else None
    url = f"{location.rstrip('/')}/{name}"
    try:
        with urllib.request.urlopen(url, timeout=HTTP_TIMEOUT) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise ImportFailed(f"cannot read {url}: HTTP {error.code}") from None
    except (urllib.error.URLError, TimeoutError) as error:
        raise ImportFailed(f"cannot read {url}: {error}") from None


def index_constants(text: str) -> dict[str, object]:
    """The constants of a generated index file: each line group is ``const NAME = <JSON>;``."""
    decoder, values, position = json.JSONDecoder(), {}, 0
    while position < len(text):
        match = CONSTANT_RE.match(text, position)
        if not match:
            raise ValueError(f"no constant at offset {position}")
        value, end = decoder.raw_decode(text, match.end())
        if text[end:end + 2] != ";\n":
            raise ValueError(f"constant {match[1]} does not end its statement")
        values[match[1]], position = value, end + 2
    return values


def linked_records(live: dict[str, bytes | None]) -> set[str]:
    """The record paths the published indexes link to."""
    paths: set[str] = set()
    for name, content in live.items():
        if content is None:
            continue
        constants = index_constants(content.decode())
        for record in constants.get("verbs", []):
            paths.add(record["source"])
        for record in constants.get("dataOps", []):
            paths.add(record["source"])
        for campaign in constants.get("macroCampaigns", []):
            paths.add(campaign["source"])
            paths |= {attempt["source"] for attempt in campaign["attempts"].values() if attempt.get("source")}
    return paths


def run(bucket: Bucket, state: State, live: str, out: Path, *, republish: bool = False) -> Outcome:
    """One import: fetch what is new, build, and fill ``out`` with what the site lacks."""
    if out.exists() and (not out.is_dir() or any(out.iterdir())):
        raise ImportFailed(f"{out} is not empty; the output is written to a new or empty directory")
    state.root.mkdir(parents=True, exist_ok=True)
    try:
        warnings = fetch_new(bucket, state)
    except BucketError as error:
        raise ImportFailed(f"cannot list the completed markers: {error}") from None
    built = build(state)
    out.mkdir(parents=True, exist_ok=True)
    site.write_indexes(out, phase=SITE_PHASE, systems=built.systems, verbs=built.verbs, verbs_excluded=built.verbs_excluded,
                       campaigns=built.campaigns, macro_excluded=built.macro_excluded,
                       dataops=built.dataops, dataops_excluded=built.dataops_excluded)
    published = {name: read_live(live, name) for name in INDEXES}
    try:
        linked = linked_records(published)
    except (UnicodeError, ValueError, KeyError, TypeError, AttributeError) as error:
        if not republish:
            raise ImportFailed(f"the published indexes at {live} cannot be read ({error}); "
                               "run again with --republish to replace them") from None
        linked = set()
    held = {name for _, receipt in receipts(state) if receipt["status"] == "fetched" for name in receipt["marker"]["files"]}
    if unknown := sorted(linked - held):
        raise ImportFailed(f"the site lists {len(unknown)} record(s) that no completed marker holds, such as {unknown[0]}; "
                           "an import never removes a published record, so add their completed markers to the bucket first")
    changed = republish or any((out / name).read_bytes() != published[name] for name in INDEXES)
    sent = [path for path in built.evidence if republish or path not in linked] if changed else []
    for path in sent:
        (out / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(built.evidence[path], out / path)
    return Outcome(changed, warnings, built, sent)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Import completed benchmark runs and build the site data.")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--bucket", help="the private results bucket; the aws CLI reads it with the environment's credentials")
    source.add_argument("--bucket-dir", type=Path, help="a local directory laid out like the bucket, for a rehearsal")
    parser.add_argument("--live", required=True, help="the published site: its base URL, or a directory that holds its files")
    parser.add_argument("--state", type=Path, required=True, help="the directory that keeps receipts and fetched runs between imports")
    parser.add_argument("--out", type=Path, required=True, help="a new or empty directory for the indexes and the records to publish")
    parser.add_argument("--republish", action="store_true",
                        help="publish even when the site already serves this data, and send every linked record again")
    parser.add_argument("--output", type=Path, help="append changed=true|false to this file (the GitHub step output)")
    args = parser.parse_args(argv)
    if not args.bucket and not args.bucket_dir:
        parser.error("name the results bucket with --bucket (RESULTS_BUCKET) or a rehearsal directory with --bucket-dir")
    if not args.live:
        parser.error("--live is empty; set it to the site URL (SITE_URL)")
    bucket = S3Bucket(args.bucket) if args.bucket else DirectoryBucket(args.bucket_dir)
    try:
        outcome = run(bucket, State(args.state), args.live, args.out, republish=args.republish)
    except ImportFailed as error:
        print(f"import: {error}", file=sys.stderr)
        return 1
    annotate = "::warning title=Import results::" if os.environ.get("GITHUB_ACTIONS") == "true" else "import: warning: "
    for warning in outcome.warnings:
        print(f"{annotate}{warning}", file=sys.stderr)
    built = outcome.built
    print(f"import: {len(built.campaigns)} campaigns and {len(built.verbs)} microbenchmark records of {len(built.systems)} systems; "
          f"{len(built.macro_excluded) + len(built.verbs_excluded)} excluded")
    print(f"import: the site {'differs' if outcome.changed else 'already serves this data'}; "
          f"{len(outcome.sent)} record file(s) to publish in {args.out}")
    if args.output:
        with args.output.open("a") as handle:
            handle.write(f"changed={'true' if outcome.changed else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
