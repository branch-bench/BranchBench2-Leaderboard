"""What a system integration imports, in one place: the connector contract,
the engine's target types, the adapter base class and the dump loader. A
contributor's connector.py and adapter.py need nothing deeper than this."""

from __future__ import annotations

from dblib.db_api import DBToolSuite, Ref, UnsupportedOperation
from dblib.target import PreparedTarget, SuiteRequest
from leaderboard.connector import Connector, DatabaseHandle
from util.import_db import load_sql_file

__all__ = [
    "Connector",
    "DatabaseHandle",
    "DBToolSuite",
    "PreparedTarget",
    "Ref",
    "SuiteRequest",
    "UnsupportedOperation",
    "load_sql_file",
]
