"""Validation primitives shared by BranchBench2 result contracts."""

from __future__ import annotations

import datetime as dt
import hashlib
import re
from pathlib import Path

from leaderboard.connector import BOARD, IDENTITY_FIELDS

MACHINE_RE = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
IDENTITY = IDENTITY_FIELDS
ENGINE_KEYS = ("name", "version", "url", "commit")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def has_type(value, kind: type) -> bool:
    return type(value) in (int, float) if kind is float else type(value) is kind


def parse_day(name: str) -> dt.date | None:
    """Return a real YYYYMMDD date, or None."""
    try:
        return dt.datetime.strptime(name, "%Y%m%d").date() if re.fullmatch(r"\d{8}", name) else None
    except ValueError:
        return None


def engine_problems(engine) -> list[str]:
    """Explain why engine provenance is not one immutable Git revision."""
    if (
        not isinstance(engine, dict)
        or set(engine) != set(ENGINE_KEYS)
        or any(not isinstance(engine[key], str) or not engine[key].strip() for key in ENGINE_KEYS)
    ):
        return [f"engine must hold {', '.join(ENGINE_KEYS)} as non-empty strings"]
    if not re.fullmatch(r"[0-9a-f]{40}", engine["commit"]):
        return ["engine.commit is not a full git SHA"]
    return []
