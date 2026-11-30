"""Assemble one public Pages release from imported or previously published results."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from leaderboard import import_results, progress, site


def read_result(source: str, name: str) -> bytes:
    content = import_results.read_live(source, name)
    if not content:
        raise ValueError(f"Missing or empty result file: {name}")
    return content


def assemble(source: str, out: Path, revision: str, runs: Path, state: import_results.State) -> None:
    indexes = {name: read_result(source, name) for name in import_results.INDEXES}
    records = import_results.linked_records(indexes)
    for name in records:
        if not import_results.FILE_RE.fullmatch(name):
            raise ValueError(f"Index links outside the public record layout: {name!r}")
    site.write_ui("prod", out, revision)
    for name, content in indexes.items():
        (out / name).write_bytes(content)
    # Require both public indexes before accepting a fallback site, even if there are no rows.
    progress.site_entries(str(out))
    for name in sorted(records):
        path = out / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(read_result(source, name))
    report = progress.snapshot(runs, state, str(out))
    (out / "progress.json").write_text(json.dumps(report) + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, help="complete imported data directory or the last published Pages URL")
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--runs", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    args = parser.parse_args()
    assemble(args.data, args.out, args.revision, args.runs, import_results.State(args.state))


if __name__ == "__main__":
    main()
