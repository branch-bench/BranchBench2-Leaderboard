"""The composition root of one benchmark child process.

The parent (run_macro, verbs) holds the lock, the server, the recovery journal
and the deadline, and launches this with an explicit environment. Here the
system's connector provisions the database, the engine runs against the
prepared target, and the database is deleted again and proven gone. When this
process dies instead, the parent deletes by the journal.
"""

from __future__ import annotations

from collections.abc import Callable

from dblib.target import PreparedTarget
from leaderboard.connector import load_connector, load_system
from leaderboard.run import RunError


def run_engine(system: str, database: str, engine: Callable[[PreparedTarget, str], object]) -> object:
    """Provision ``database`` on ``system``, call ``engine`` with the prepared
    target and the system's display name, then delete the database."""
    server = load_connector(system)
    display_name = load_system(system)["system"]
    handle = server.provision(database)
    try:
        result = engine(server.prepare_target(handle), display_name)
    finally:
        server.delete(database)
    if server.exists(database):
        raise RunError(f"{database} still exists after delete")
    return result
