"""Select integrations supplied by the pinned BranchBench engine."""

from __future__ import annotations

import os
from pathlib import Path

from dblib.connector import (
    Connector,
    connector_names as engine_connector_names,
    load_connector as engine_load_connector,
)
from dblib.systems import (
    IDENTITY_FIELDS,
    load_system,
    parse_system,
    system_catalog as engine_system_catalog,
    system_dir,
    system_identity,
)

BOARD = Path(__file__).resolve().parent
# A child process or lifecycle script receives these variables, the locale
# (LC_*), libpq (PG*) and leaderboard (DBFORK_*) settings, the system's declared
# credentials, and the prefixes its connector declares.
CHILD_ENV_NAMES = ("HOME", "LANG", "LOGNAME", "PATH", "SHELL", "TMPDIR", "TZ", "USER", "MACRO_SPILL_ROWS")
CHILD_ENV_PREFIXES = ("DBFORK_", "LC_", "PG")


def child_environment(meta: dict, server: Connector, **extra: str) -> dict[str, str]:
    """Return only environment variables explicitly allowed for this system."""
    names = {*CHILD_ENV_NAMES, *meta["credentials"]}
    prefixes = (*CHILD_ENV_PREFIXES, *server.environment)
    env = {key: value for key, value in os.environ.items()
           if key in names or key.startswith(prefixes)}
    env.update(extra)
    return env


def system_catalog(*, runnable: bool = False) -> dict[str, dict]:
    """Every published system, or with ``runnable`` the ones this application can
    benchmark: an engine connector, and for a self-hosted system a server the
    engine can start (a server block in system.json, or lifecycle scripts)."""
    catalog = engine_system_catalog()
    if not runnable:
        return catalog
    connectors = set(engine_connector_names())
    return {name: meta for name, meta in catalog.items()
            if name in connectors and (meta["hosted"] == "yes" or has_managed_server(name, meta))}


def has_managed_server(name: str, meta: dict) -> bool:
    """Whether the engine can start this self-hosted system's server unattended."""
    try:
        from dblib.systems import lifecycle_kind
    except ImportError:   # an engine that required lifecycle scripts of every self-hosted system
        return all((system_dir(name) / step).is_file() for step in ("start", "check", "stop"))
    return lifecycle_kind(name, meta) is not None


def connector_names() -> list[str]:
    return list(system_catalog(runnable=True))


def load_connector(name: str) -> Connector:
    if name not in connector_names():
        raise ValueError(f"no runnable system named {name!r}")
    return engine_load_connector(name, state_dir=BOARD / ".runs")
