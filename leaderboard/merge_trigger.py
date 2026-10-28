"""Validate one self-hosted system for a manual alpha benchmark."""

from __future__ import annotations

import argparse
import re

from leaderboard.connector import connector_names, load_system


def select_system(system: str) -> str:
    if not re.fullmatch(r"[a-z][a-z0-9_]*", system):
        raise ValueError("system must start with a lowercase letter and use only [a-z0-9_]")
    if system not in connector_names():
        raise ValueError(f"{system}: no existing runnable system")
    if load_system(system)["hosted"] != "no":
        raise ValueError(f"{system}: the alpha workflow accepts only self-hosted systems")
    return system


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--system", required=True)
    args = parser.parse_args()
    try:
        system = select_system(args.system)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(system)


if __name__ == "__main__":
    main()
