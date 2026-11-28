"""Imported engine runs: historical evidence listed apart from the leaderboard's records.

An archive is a folder of macrobenchmark summaries that the engine wrote on its
own, at <board>/archive/macro/<archive>/<backend>/<run>_e2e_stats.json. No
leaderboard runner made these runs. The engine does not record the hardware, the
database version, its own revision or a cleanup verdict, so an archive has none,
and nothing here adds one. The page lists the runs in a table of their own: the
elapsed seconds and the invariant result of each run, without a rank.

Only what a summary file holds is read. Its Parquet trace is not needed and is
not copied to the site.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from leaderboard.connector import system_catalog
from leaderboard.validation import BOARD
from leaderboard.validate_macro import SCENARIOS, counter, credentials, evidence_problems, evidence_summary, non_finite, seconds

ARCHIVE_RE = re.compile(r"archive/macro/[A-Za-z0-9][A-Za-z0-9._-]*/[a-z0-9_]+/[A-Za-z0-9][A-Za-z0-9._-]*_e2e_stats\.json")
# Why no imported run can be a leaderboard result, whatever its summary holds.
NO_PROVENANCE = ("the run did not go through the leaderboard runner: its hardware, database version, "
                 "engine revision and cleanup verdict are not recorded")


def summary_problems(raw) -> list[str]:
    """Why an engine summary cannot be listed. Empty means its run can be shown as recorded."""
    if not isinstance(raw, dict):
        return ["not a JSON object"]
    problems = []
    if not all(isinstance(raw.get(key), str) and raw[key].strip() for key in ("run_id", "backend", "status")):
        problems.append("run_id, backend and status must be non-empty strings")
    if raw.get("scenario") not in SCENARIOS:
        problems.append(f"unknown scenario {raw.get('scenario')!r}")
    if not seconds(raw.get("elapsed_sec")):
        problems.append("elapsed_sec is not a non-negative finite number")
    invariants = raw.get("invariants")
    if (not isinstance(invariants, dict) or not isinstance(invariants.get("results"), list)
            or not all(counter(invariants.get(key)) for key in ("checked", "passed", "failed", "not_applicable"))):
        problems.append("invariant summary is missing or malformed")
    problems += [f"{where} looks like a credential" for where in credentials(raw)]
    problems += [f"{where} is not a finite number" for where in non_finite(raw)]
    return problems


def build_archive(board: Path = BOARD) -> tuple[list[dict], list[dict]]:
    """Every listable run of every archive on the board, and the summaries that cannot be listed."""
    board = board.resolve()
    catalog = system_catalog()
    runs, excluded = [], []
    for path in sorted(board.glob("archive/macro/*/*/*_e2e_stats.json")):
        rel = path.relative_to(board).as_posix()
        # A symlink is never read and never listed, so the site has no file to copy for it.
        if not ARCHIVE_RE.fullmatch(rel) or any(part.is_symlink() for part in (path, *path.parents[:4])):
            continue
        try:
            raw = json.loads(path.read_text())
        except (OSError, ValueError) as error:
            excluded.append({"system": "archive", "source": rel, "reason": f"unreadable engine summary: {error}"})
            continue
        if problems := summary_problems(raw):
            excluded.append({"system": "archive", "source": rel, "reason": "invalid engine summary: " + "; ".join(problems)})
            continue
        evidence = evidence_summary(raw)
        key = raw["backend"].lower()
        runs.append({
            "archive": path.parts[-3],
            "source": rel,
            "backend": raw["backend"],
            "folder": key if key in catalog else None,
            "system": catalog[key]["system"] if key in catalog else raw["backend"],
            "scenario": raw["scenario"],
            "elapsed_sec": raw["elapsed_sec"],
            "evidence": evidence,
            # The recorded reasons this run has no rank, the missing provenance first.
            "unverified": [NO_PROVENANCE, *evidence_problems(evidence)],
        })
    return runs, excluded
