"""Shared process, server, and provenance support for BranchBench2 runners."""

from __future__ import annotations

import importlib
import importlib.metadata
import json
import os
import re
import select
import signal
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

import psycopg2

from leaderboard.connector import BOARD
from leaderboard.validation import sha256

ROOT = BOARD.parent
RUNS = BOARD / ".runs"
# What a run imports or reads. Generated evidence and website configuration are
# outputs, so they never make a benchmark source snapshot dirty.
CODE_PATHS = [
    "leaderboard",
    "pyproject.toml",
    "uv.lock",
    ":!leaderboard/*/macro/*",
    ":!leaderboard/*/verbs/*",
    ":!leaderboard/*/dataops/*",
    ":!leaderboard/archive/*",
    ":!leaderboard/.site/*",
    ":!leaderboard/publish.json",
    ":!leaderboard/data.js",
    ":!leaderboard/macro-data.js",
]
ENGINE = "db-fork"
SCRIPT_TIMEOUT = 900
VENDOR_TIMEOUT = 1200
READY_TIMEOUT = 180
STOP_TIMEOUT = 60


class RunError(Exception):
    """The run cannot produce a valid result."""


class DeadlineExpired(BaseException):
    """Abort a bounded operation without being handled as an ordinary failure."""


def environment() -> dict:
    """Return the concrete machine, with honest unknowns."""
    cpu = None
    try:
        if sys.platform == "darwin":
            cpu = subprocess.run(
                ["sysctl", "-n", "machdep.cpu.brand_string"],
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            ).stdout.strip() or None
        elif Path("/proc/cpuinfo").is_file():
            cpu = next(
                (
                    line.split(":", 1)[1].strip()
                    for line in Path("/proc/cpuinfo").read_text().splitlines()
                    if line.startswith("model name")
                ),
                None,
            )
    except (OSError, subprocess.SubprocessError):
        cpu = None
    try:
        memory = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    except (OSError, ValueError):
        memory = None
    return {
        "cpu": cpu,
        "cpus": os.cpu_count(),
        "memory_bytes": memory if isinstance(memory, int) and memory > 0 else None,
    }


def engine_provenance() -> dict:
    """Return the immutable Git revision of the installed benchmark engine."""
    dist = importlib.metadata.distribution(ENGINE)
    direct = json.loads(dist.read_text("direct_url.json") or "{}")
    vcs = direct.get("vcs_info") or {}
    if (
        "dir_info" in direct
        or vcs.get("vcs") != "git"
        or not re.fullmatch(r"[0-9a-f]{40}", vcs.get("commit_id", ""))
    ):
        raise RunError(
            f"{ENGINE} must be installed from an immutable Git revision, not an editable or path "
            "dependency; run uv sync --frozen"
        )
    return {
        "name": dist.metadata["Name"],
        "version": dist.version,
        "url": direct["url"],
        "commit": vcs["commit_id"],
    }


def wait_for_postgres(conn) -> None:
    """Use interruptible Python waits instead of blocking libpq calls."""
    while (state := conn.poll()) != psycopg2.extensions.POLL_OK:
        if state == psycopg2.extensions.POLL_READ:
            select.select([conn.fileno()], [], [])
        elif state == psycopg2.extensions.POLL_WRITE:
            select.select([], [conn.fileno()], [])
        else:
            raise psycopg2.OperationalError(f"unexpected PostgreSQL poll state: {state}")


@contextmanager
def bounded(seconds: float, label: str):
    """Bound socket, SQL, and subprocess waits on the Unix runner."""

    def expired(*_):
        raise DeadlineExpired(f"{label} passed its {seconds:g} s deadline")

    previous_handler = signal.signal(signal.SIGALRM, expired)
    previous_callback = psycopg2.extensions.get_wait_callback()
    psycopg2.extensions.set_wait_callback(wait_for_postgres)
    signal.setitimer(signal.ITIMER_REAL, seconds, 1)
    try:
        yield
    except DeadlineExpired as error:
        raise RunError(str(error)) from None
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)
        psycopg2.extensions.set_wait_callback(previous_callback)


def lifecycle(sysdir: Path, step: str, env: dict[str, str]) -> bool:
    """Run one packaged install, start, check, or stop script."""
    script = sysdir / step
    if not script.exists():
        return True
    output = subprocess.DEVNULL if step == "check" else None
    return (
        subprocess.run(
            ["bash", str(script)],
            env=env,
            stdout=output,
            stderr=output,
            timeout=STOP_TIMEOUT if step == "stop" else SCRIPT_TIMEOUT,
        ).returncode
        == 0
    )


def start_server(sysdir: Path, env: dict[str, str]) -> None:
    if not lifecycle(sysdir, "install", env):
        raise RunError(f"{sysdir.name}: install or start failed")
    importlib.invalidate_caches()
    if not lifecycle(sysdir, "start", env):
        raise RunError(f"{sysdir.name}: install or start failed")
    deadline = time.monotonic() + READY_TIMEOUT
    while not lifecycle(sysdir, "check", env):
        if time.monotonic() > deadline:
            raise RunError(f"{sysdir.name}: server failed its check for {READY_TIMEOUT} s")
        time.sleep(0.5)


@contextmanager
def catch_sigterm():
    """Turn SIGTERM into KeyboardInterrupt so cleanup still runs."""

    def handler(*_):
        raise KeyboardInterrupt

    previous = signal.signal(signal.SIGTERM, handler)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous)


def journal(system: str) -> Path:
    """Return the private recovery journal for one system."""
    return RUNS / f"{system}.journal.json"


def scrub(text: str) -> str:
    """Mask the password of any connection URI."""
    return re.sub(r"(://[^:/@\s]+):[^@/\s]*@", r"\1:***@", text)


def source_snapshot(code_paths: list[str], *extra: Path) -> dict:
    """Capture effective inputs, including edits to an already-dirty tree."""

    def git(*args: str) -> str:
        return subprocess.run(
            ["git", "-C", str(ROOT), *args],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout

    files = git(
        "ls-files",
        "--cached",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        *code_paths,
    )
    paths = {ROOT / name for name in files.split("\0") if name} | set(extra)
    return {
        "commit": git("rev-parse", "HEAD").strip(),
        "status": git("status", "--porcelain", "--", *code_paths),
        "files": {str(path): sha256(path) if path.is_file() else None for path in paths},
    }
