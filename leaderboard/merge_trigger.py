"""Select one self-hosted system for the maintainer-merge workflow."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path

from dblib.connector import connector_names


def select_system(
    repo: Path, *, before: str | None = None, after: str | None = None,
    system: str | None = None,
) -> str:
    if system is not None:
        if before is not None or after is not None:
            raise ValueError("use --system or --before with --after, not both")
    else:
        for revision in (before, after):
            if revision is None or not re.fullmatch(r"[0-9a-fA-F]{40}", revision):
                raise ValueError("--before and --after must be 40-character Git SHAs")
            if revision == "0" * 40:
                raise ValueError("initial pushes and branch deletions do not select a benchmark")
        changed = subprocess.run(
            ["git", "diff", "--name-only", "--no-renames", "-z", before, after,
             "--", "leaderboard/systems/"],
            cwd=repo, check=True, capture_output=True, text=True,
        ).stdout
        systems = {
            parts[2]
            for path in changed.split("\0")
            if len(parts := path.split("/", 3)) == 4 and parts[2] != "_shared"
        }
        if len(systems) != 1:
            raise ValueError("a benchmark merge must change exactly one system")
        system = systems.pop()
    if not re.fullmatch(r"[a-z][a-z0-9_]*", system):
        raise ValueError("system must start with a lowercase letter and use only [a-z0-9_]")
    directory = repo / "leaderboard" / "systems" / system
    if not (directory / "system.json").is_file() or system not in connector_names():
        raise ValueError(f"{system}: no existing runnable system")
    metadata = json.loads((directory / "system.json").read_text())
    if not isinstance(metadata, dict) or metadata.get("hosted") != "no":
        raise ValueError(f"{system}: the merge workflow accepts only self-hosted systems")
    return system


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before")
    parser.add_argument("--after")
    parser.add_argument("--system")
    args = parser.parse_args()
    try:
        system = select_system(Path(__file__).resolve().parents[1], **vars(args))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    print(system)


if __name__ == "__main__":
    main()
