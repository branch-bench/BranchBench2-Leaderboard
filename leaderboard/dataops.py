"""Run the BranchBench2 point and range data operations on one system.

An extension lane, separate from the 8-operation branch-operation grid. It measures
point read, range read, point update and range update on one table of the
engine's bundled CH-benCHmark sample. Each operation runs once with one client,
for latency, and once with several clients, for throughput. Every point is one
microbench.runner2 run against the database this runner provisioned.

From the repository root:
    python -m leaderboard.dataops <system> --machine <label>

Throughput is successful calls per wall-clock second of the timed interval.
Summed call latencies are recorded beside it and are never the denominator:
with overlapping clients they add up to several times the wall-clock time.

Each point keeps the latency of every successful timed call, so the median, the
mean and the distribution all come from the same samples. Warm-up calls are not
recorded. A one-client point also reads the database's storage before and after
each call, outside the latency timer. With several clients a storage change
cannot be attributed to one call, so those points record no storage.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import platform
import re
import secrets
import shutil
import signal
import statistics
import subprocess
import sys
from collections.abc import Iterable
from dataclasses import dataclass
from importlib.resources import files
from pathlib import Path

import pyarrow.parquet as pq

from leaderboard import run_macro, runtime, verbs
from leaderboard.build_macro import host_identity
from leaderboard.child import run_engine
from leaderboard.connector import child_environment, connector_names, load_connector, load_system, system_catalog, system_dir
from leaderboard.runtime import RunError, engine_provenance, scrub
from leaderboard.validation import BOARD, MACHINE_RE, engine_problems, parse_day
from leaderboard.validate_macro import ATTEMPT_RE, ENVIRONMENT, EXECUTION_PROFILES, HEX, RUN_PHASES

DATAOPS_SUITE = "dataops-1"
DATAOPS_RE = re.compile(r"[a-z0-9_]+/dataops/\d{8}/bb_[0-9a-f]{8}\.json")
HASHLESS_SOURCE = ("commit", "dirty", "changed_during_run")
DATAOPS_RUNS = runtime.RUNS / "dataops"
ROOT = BOARD.parent
# The lane's operations and the engine operation each one runs.
OPERATIONS = {"point_read": "READ", "range_read": "RANGE_READ", "point_update": "UPDATE", "range_update": "RANGE_UPDATE"}
RANGE_OPERATIONS = ("range_read", "range_update")
# The engine's bundled CH-benCHmark sample and the table with a single integer key.
DATASET = "db_setup/ch_benchmark_seed.sql"
TABLE = "item"
DEFAULT_CLIENTS = (1, 8)
DEFAULT_RANGE_SIZE = 100
DEFAULT_CALLS = 200
DEFAULT_WARMUP = 20
DEFAULT_DEADLINE_MIN = 60.0
LANE_FILE = "lane.json"  # what the child reports about the target beside the engine's own files
# The start barrier releases every client slightly before the first call starts.
INTERVAL_SLACK_SEC = 0.05
QUANTILES = ("min", "p10", "p50", "p90", "max")
STORAGE_SCOPES = ("database", "server", "project")  # what the system adapter's storage reading covers


@dataclass(frozen=True)
class Call:
    """One timed call of one client: an EXEC row of the engine's result file."""

    ok: bool
    latency: float
    start: float
    end: float
    # The storage readings around the call, or 0 when the engine took none.
    storage_before: int = 0
    storage_after: int = 0


def point_id(operation: str, clients: int) -> str:
    return f"{operation}:clients={clients}"


def expected_points(operations: Iterable[str], clients: Iterable[int]) -> list[str]:
    return [point_id(operation, count) for operation in operations for count in clients]


def dataset_path() -> Path:
    return Path(str(files("db_setup") / "ch_benchmark_seed.sql"))


def latency_quantiles(latencies: list[float]) -> dict | None:
    """The mean and the spread of the successful calls' latencies. None when no call succeeded."""
    if not latencies:
        return None
    ordered = sorted(latencies)
    deciles = statistics.quantiles(ordered, n=10, method="inclusive") if len(ordered) > 1 else [ordered[0]] * 9
    return {"n": len(ordered), "mean": statistics.fmean(ordered), "min": ordered[0], "p10": deciles[0],
            "p50": statistics.median(ordered), "p90": deciles[8], "max": ordered[-1]}


def storage_change(calls: list[Call], clients: int, scope: str | None) -> dict | None:
    """The signed storage change per successful call of a one-client point, or None
    when it was not measured or cannot be attributed to one call. A reading of 0
    bytes is a reading the engine could not take, never a database's real size."""
    deltas = [call.storage_after - call.storage_before for call in calls
              if call.ok and call.storage_before > 0 and call.storage_after > 0]
    if clients != 1 or scope not in STORAGE_SCOPES or not deltas:
        return None
    return {"scope": scope, "n": len(deltas), "p50": statistics.median(deltas), "min": min(deltas), "max": max(deltas)}


def summarize_point(operation: str, clients: int, calls_per_client: int, range_size: int, calls: list[Call],
                    interval_sec: float, engine: dict, storage_scope: str | None = None) -> dict:
    """One point's evidence from its raw calls and the engine's timed interval.

    ``interval_sec`` is the wall-clock window from the moment every client was
    released to the moment the last client finished. Throughput divides the
    successful calls by that window, whatever the clients' latencies add up to.
    """
    succeeded = [call for call in calls if call.ok]
    failed_rows = len(calls) - len(succeeded)
    # A call that raised before it reached the database left no row, so the engine's own count of raised calls is
    # the number of failed calls. A call that failed while connecting has a row without timestamps.
    raised = engine.get("failed_ops")
    failed = raised if type(raised) is int and raised >= failed_rows else failed_rows
    clocked = [call for call in calls if call.start > 0 and call.end > 0]
    span = max((call.end for call in clocked), default=0.0) - min((call.start for call in clocked), default=0.0)
    usable = math.isfinite(interval_sec) and interval_sec > 0
    return {
        "id": point_id(operation, clients),
        "operation": operation,
        "clients": clients,
        "range_size": range_size if operation in RANGE_OPERATIONS else None,
        "intended": clients * calls_per_client,
        "successful": len(succeeded),
        "failed": failed,
        "interval_sec": interval_sec if usable else None,
        "throughput_ops_per_sec": (len(succeeded) / interval_sec if usable else None) if succeeded else None,
        "latency": latency_quantiles([call.latency for call in succeeded]),
        "samples_sec": [call.latency for call in succeeded],
        "summed_latency_sec": sum(call.latency for call in succeeded),
        "storage": storage_change(calls, clients, storage_scope),
        "raw": {"ok_calls": len(succeeded), "failed_calls": failed_rows, "span_sec": span},
        "engine": {key: engine.get(key) for key in ("total_ops", "failed_ops", "elapsed_time", "throughput", "wall_time")},
    }


def point_problems(point: dict, calls_per_client: int) -> list[str]:
    """Why a point's numbers do not agree with its own raw counts. Empty means they do."""
    pid = point.get("id")
    raw, engine = point.get("raw"), point.get("engine")
    counts = [point.get(key) for key in ("clients", "intended", "successful", "failed")]
    if (not isinstance(raw, dict) or not isinstance(engine, dict)
            or any(type(count) is not int or count < 0 for count in counts)):
        return [f"point {pid} is malformed"]
    clients, intended, successful, failed = counts
    problems = []
    if point.get("operation") not in OPERATIONS or clients < 1 or pid != point_id(point["operation"], clients):
        return [f"point {pid} does not name its own operation and client count"]
    failed_rows = raw.get("failed_calls")
    if type(failed_rows) is not int or not 0 <= failed_rows <= failed or engine.get("failed_ops") != failed:
        problems.append(f"point {pid} failed calls disagree with the raw rows or the engine summary")
    if intended != clients * calls_per_client:
        problems.append(f"point {pid} intends {intended} calls, not {clients} clients x {calls_per_client}")
    if successful + failed != intended:
        problems.append(f"point {pid} records {successful} successful and {failed} failed calls of {intended} intended")
    if raw.get("ok_calls") != successful or engine.get("total_ops") != successful:
        problems.append(f"point {pid} successful calls disagree with the raw rows or the engine summary")
    if successful == 0:
        if point.get("latency") is not None:
            problems.append(f"point {pid} with no successful calls must have null latency")
        if point.get("throughput_ops_per_sec") is not None:
            problems.append(f"point {pid} with no successful calls must have null throughput")
        if point.get("storage") is not None:
            problems.append(f"point {pid} with no successful calls must have null storage")
        if not (isinstance(point.get("samples_sec"), list) and len(point["samples_sec"]) == 0):
            problems.append(f"point {pid} with no successful calls must have empty samples_sec")
        if not (_positive(point.get("summed_latency_sec"), zero=True) and point["summed_latency_sec"] == 0):
            problems.append(f"point {pid} with no successful calls must have zero summed latency")
        interval = point.get("interval_sec")
        if interval is not None and (not _positive(interval) or interval != engine.get("elapsed_time")):
            problems.append(f"point {pid} has no timed interval from the engine")
        span = raw.get("span_sec")
        if not _positive(span, zero=True) or (interval is not None and _positive(interval) and span > interval + INTERVAL_SLACK_SEC):
            problems.append(f"point {pid} raw calls span {span!r} s, outside the timed interval")
        return problems
    if not isinstance(point.get("latency"), dict):
        return problems + [f"point {pid} is malformed"]
    interval, throughput = point.get("interval_sec"), point.get("throughput_ops_per_sec")
    if not _positive(interval) or interval != engine.get("elapsed_time"):
        return problems + [f"point {pid} has no timed interval from the engine"]
    if not _positive(throughput) or not math.isclose(throughput, successful / interval, rel_tol=1e-9):
        problems.append(f"point {pid} throughput is not successful calls per second of the timed interval")
    span = raw.get("span_sec")
    if not _positive(span, zero=True) or span > interval + INTERVAL_SLACK_SEC:
        problems.append(f"point {pid} raw calls span {span!r} s, outside the {interval:g} s timed interval")
    latency, samples = point["latency"], point.get("samples_sec")
    if latency.get("n") != successful or not all(_positive(latency.get(key), zero=True) for key in (*QUANTILES, "mean")):
        problems.append(f"point {pid} latency quantiles do not cover its successful calls")
    elif not latency["min"] <= latency["p10"] <= latency["p50"] <= latency["p90"] <= latency["max"]:
        problems.append(f"point {pid} latency quantiles are out of order")
    elif (not isinstance(samples, list) or len(samples) != successful
          or not all(_positive(sample, zero=True) for sample in samples)):
        problems.append(f"point {pid} does not hold one latency sample per successful call")
    elif (not math.isclose(latency["mean"], statistics.fmean(samples), rel_tol=1e-9)
          or not math.isclose(latency["p50"], statistics.median(samples), rel_tol=1e-9)):
        problems.append(f"point {pid} mean or median latency is not that of its samples")
    elif (not _positive(point.get("summed_latency_sec"), zero=True)
          or not math.isclose(point["summed_latency_sec"], math.fsum(samples), rel_tol=1e-9, abs_tol=1e-12)):
        problems.append(f"point {pid} summed latency is not the sum of its samples")
    storage = point.get("storage")
    if storage is not None and (
            clients != 1 or not isinstance(storage, dict) or storage.get("scope") not in STORAGE_SCOPES
            or type(storage.get("n")) is not int or not 1 <= storage["n"] <= successful
            or any(type(storage.get(key)) not in (int, float) or not math.isfinite(storage[key]) for key in ("p50", "min", "max"))
            or not storage["min"] <= storage["p50"] <= storage["max"]):
        problems.append(f"point {pid} storage change is malformed or attributed to several clients")
    return problems


def _positive(value, *, zero: bool = False) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and (value >= 0 if zero else value > 0)


def read_point(outdir: Path, database: str, operation: str, clients: int, calls_per_client: int, range_size: int) -> dict | None:
    """The evidence of one point from the engine's summary and result rows, or None when the engine left none."""
    run_id = f"{database}_{operation}_c{clients}"
    summary_file = outdir / f"{run_id}_{OPERATIONS[operation]}_threads{clients}_summary.json"
    rows_file = outdir / f"{run_id}.parquet"
    columns = ["op_name", "status", "latency", "start_time", "end_time", "disk_size_before", "disk_size_after"]
    try:
        engine = json.loads(summary_file.read_text())
        rows = pq.ParquetFile(rows_file).read(columns=columns).to_pylist()
        scope = json.loads((outdir / LANE_FILE).read_text()).get("storage_scope")
    except (OSError, ValueError, AttributeError):  # a missing or unreadable file is a point without evidence
        return None
    if not isinstance(engine, dict):
        return None
    calls = [Call(row["status"] == "OK", float(row["latency"]), float(row["start_time"]), float(row["end_time"]),
                  int(row["disk_size_before"] or 0), int(row["disk_size_after"] or 0))
             for row in rows if row["op_name"] == "EXEC"]
    interval = engine.get("elapsed_time")
    return summarize_point(operation, clients, calls_per_client, range_size, calls,
                           float(interval) if _positive(interval) else math.nan, engine, scope)


def classify(points: list[dict], expected: list[str], calls_per_client: int, *, exit_code: int, timed_out: bool) -> dict:
    """The run's outcome from its points. A call that failed is a measured result,
    so only missing or inconsistent evidence keeps a run from being verified."""
    reasons = []
    if timed_out:
        reasons.append("data-operation child exceeded its deadline")
    if exit_code != 0:
        reasons.append(f"child exited with code {exit_code}")
    by_id: dict[str, dict] = {}
    has_duplicate = False
    for point in points:
        if not isinstance(point, dict) or not isinstance(point.get("id"), str):
            reasons.append("point must be an object with a string id")
            continue
        pid = point["id"]
        if pid in by_id:
            has_duplicate = True
        else:
            by_id[pid] = point
    if missing := [pid for pid in expected if pid not in by_id]:
        reasons.append(f"missing {len(missing)} expected point(s): {', '.join(missing[:5])}")
    if has_duplicate or set(by_id) - set(expected):
        reasons.append("points hold a duplicate or an unexpected point")
    for point in points:
        if isinstance(point, dict) and isinstance(point.get("id"), str):
            reasons += point_problems(point, calls_per_client)
    if not reasons:
        return {"status": "verified", "reasons": []}
    return {"status": "failed" if timed_out or exit_code != 0 else "unverified", "reasons": reasons}


def run_child(argv: list[str]) -> int:
    """The child: provision the run's database, load the sample, run every point, delete the database."""
    from microbench import runner2, task2_pb2 as tp

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--system", required=True)
    parser.add_argument("--database", required=True)
    parser.add_argument("--outdir", required=True)
    parser.add_argument("--operations", required=True)
    parser.add_argument("--clients", required=True)
    parser.add_argument("--range-size", type=int, required=True)
    parser.add_argument("--calls", type=int, required=True)
    parser.add_argument("--warmup", type=int, required=True)
    args = parser.parse_args(argv)

    def measure(target, name):
        scope = getattr(target.suite_type, "STORAGE_SCOPE", None)
        (Path(args.outdir) / LANE_FILE).write_text(json.dumps({"storage_scope": scope}))
        for operation in args.operations.split(","):
            for clients in (int(count) for count in args.clients.split(",")):
                # Storage is read around each call only when one client runs alone.
                task = tp.TaskConfig(run_id=f"{args.database}_{operation}_c{clients}", table_name=TABLE,
                                     scale_factor=1, num_threads=clients, measure_storage=clients == 1)
                bench = task.operation_benchmark
                bench.operation = tp.OperationType.Value(OPERATIONS[operation])
                bench.num_ops = args.calls
                bench.warmup_ops = args.warmup
                if operation in RANGE_OPERATIONS:
                    bench.range_config.range_size = args.range_size
                try:
                    runner2.run(task, target, name, args.outdir)
                except Exception as error:  # the engine's failure at one point is recorded as a missing point; the others still run
                    print(f"{point_id(operation, clients)} failed: {type(error).__name__}: {error}", flush=True)

    run_engine(args.system, args.database, measure, dump=dataset_path())
    return 0


def provenance(snapshot: dict, env: dict) -> dict:
    """Where the record came from: commits and runtime, with no content digest."""
    exec_profile = os.environ.get("DBFORK_EXECUTION_PROFILE") or "local_single_host"
    if exec_profile not in EXECUTION_PROFILES:
        raise RunError(f"invalid DBFORK_EXECUTION_PROFILE {exec_profile!r}")
    return {
        "source": {"commit": snapshot["commit"], "dirty": bool(snapshot["status"].strip()),
                   "changed_during_run": runtime.source_snapshot(runtime.CODE_PATHS) != snapshot},
        "engine": engine_provenance(),
        "python": platform.python_version(),
        "platform": f"{platform.system()} {platform.release()} {platform.machine()}",
        "environment": env,
        "execution_profile": exec_profile,
    }


def run(system: str, machine: str, out: Path, *, operations: list[str] | None = None, clients: list[int] | None = None,
        range_size: int = DEFAULT_RANGE_SIZE, calls: int = DEFAULT_CALLS, warmup: int = DEFAULT_WARMUP,
        deadline_min: float = DEFAULT_DEADLINE_MIN) -> int:
    operations = list(operations or OPERATIONS)
    clients = list(clients or DEFAULT_CLIENTS)
    if not MACHINE_RE.fullmatch(machine or ""):
        raise RunError(f"machine label {machine!r} must match {MACHINE_RE.pattern}")
    if any(operation not in OPERATIONS for operation in operations) or len(set(operations)) != len(operations):
        raise RunError(f"--operations must be distinct names from {', '.join(OPERATIONS)}")
    if not clients or any(count < 1 for count in clients) or len(set(clients)) != len(clients):
        raise RunError("--clients must be distinct positive integers")
    if range_size < 1 or calls < 1 or warmup < 0:
        raise RunError("--range-size and --calls must be positive, and --warmup must not be negative")
    if not math.isfinite(deadline_min) or deadline_min <= 0:
        raise RunError("--deadline-min must be finite and greater than zero")
    if os.environ.get("DBFORK_NATIVE_ONLY"):
        raise RunError("DBFORK_NATIVE_ONLY is set in the environment; unset it before running data operations")
    server, sysdir, meta = load_connector(system), system_dir(system), load_system(system)
    if meta["hosted"] == "yes":
        raise RunError("data operations run only on self-hosted systems")
    snapshot = runtime.source_snapshot(runtime.CODE_PATHS)
    if snapshot["status"].strip():
        raise RunError("the working tree has uncommitted changes; commit them first")
    if run_macro.port_answers(server.scope()):
        raise RunError(f"a server already answers on {server.scope()['host']}:{server.scope()['port']}; stop it first")
    if run_macro.pid_alive(system):
        raise RunError(f"{run_macro.pid_file(system)} names a live process this runner did not start")

    run_id = f"bb_{secrets.token_hex(4)}"
    outdir = DATAOPS_RUNS / run_id
    outdir.mkdir(parents=True, exist_ok=True)
    started = dt.datetime.now(dt.UTC)
    env = runtime.environment()
    child_env = child_environment(meta, server, PYTHON=sys.executable, DBFORK_STATE_DIR=str(runtime.RUNS))
    started_here, stop_status = False, "not_started"
    cleanup = {"status": "not_run", "detail": "run did not reach cleanup"}
    timed_out, exit_code, output = False, -1, ""
    with runtime.catch_sigterm():
        try:
            try:
                runtime.start_server(sysdir, child_env)
            finally:
                started_here = run_macro.pid_file(system).exists()
            if server.needs_psql and shutil.which("psql") is None:
                raise RunError("psql is not on PATH")
            version = server.version()
            if (leftover := run_macro.verified_cleanup(system, server))["status"] != "verified":
                raise RunError(f"cannot delete what an earlier run left behind: {leftover['detail']}")
            run_macro.write_journal(system, {"run_id": run_id, "name": run_id, "scope": server.scope()})
            command = [sys.executable, "-m", "leaderboard.dataops", "--child-runner", "--system", system,
                       "--database", run_id, "--outdir", str(outdir), "--operations", ",".join(operations),
                       "--clients", ",".join(map(str, clients)), "--range-size", str(range_size),
                       "--calls", str(calls), "--warmup", str(warmup)]
            try:
                process = verbs.launch_verbs_child(command, cwd=ROOT, env=child_env, timeout=deadline_min * 60.0)
                exit_code, output = process.returncode, process.stdout or ""
            except subprocess.TimeoutExpired as expired:
                timed_out, exit_code = True, -signal.SIGALRM
                output = expired.output if isinstance(expired.output, str) else (expired.output or b"").decode("utf-8", "replace")
            finally:
                cleanup = run_macro.verified_cleanup(system, server)
        finally:
            if started_here:
                try:
                    with runtime.bounded(runtime.STOP_TIMEOUT, "server stop"):
                        stopped = runtime.lifecycle(sysdir, "stop", child_env)
                except (RunError, OSError, subprocess.SubprocessError):
                    stopped = False
                stop_status = ("stopped" if stopped and not run_macro.pid_alive(system)
                               and not run_macro.port_answers(server.scope()) else "failed")
    (outdir / "dataops.log").write_text(scrub(output))
    points = [point for operation in operations for count in clients
              if (point := read_point(outdir, run_id, operation, count, calls, range_size)) is not None]
    outcome = classify(points, expected_points(operations, clients), calls, exit_code=exit_code, timed_out=timed_out)
    record = provenance(snapshot, env)
    if record["source"]["changed_during_run"]:
        outcome = {"status": "unverified", "reasons": [*outcome["reasons"], "tracked sources changed during the run"]}
    payload = {
        "suite": DATAOPS_SUITE,
        "run_id": run_id,
        "system": meta["system"],
        "machine": machine,
        "date": started.date().isoformat(),
        "started": started.isoformat(timespec="seconds"),
        "version": version,
        "native_only": False,
        "workload": {"dataset": DATASET, "table": TABLE, "operations": operations, "clients": clients,
                     "range_size": range_size, "calls_per_client": calls, "warmup_calls_per_client": warmup},
        "exit_code": exit_code,
        "timed_out": timed_out,
        "outcome": outcome,
        "cleanup": cleanup,
        "server": {"started_here": started_here, "stop": stop_status},
        "points": points,
        **record,
    }
    dest = run_macro.write_json(out / system / "dataops" / started.strftime("%Y%m%d") / f"{run_id}.json", payload)
    print(f"dataops {run_id}: {outcome['status']} (exit {exit_code}, cleanup {cleanup['status']}, stop {stop_status}); {dest}",
          flush=True)
    return 0 if outcome["status"] == "verified" and cleanup["status"] == "verified" and stop_status == "stopped" else 1


def hashless(data: dict) -> bool:
    """Whether this record came from the engine producer (carries phase, no outcome verdict)."""
    return "phase" in data


def _catalog(systems: dict[str, dict] | None) -> dict[str, dict]:
    return system_catalog() if systems is None else systems


def _system_meta(system_key: str, systems: dict[str, dict] | None) -> dict:
    return load_system(system_key) if systems is None else systems[system_key]


def validate_dataops(path: Path, board: Path = BOARD, systems: dict[str, dict] | None = None) -> list[str]:
    """Every schema, provenance, cleanup or consistency problem of one data-operation record."""
    if _through_symlink(path, board):
        return [f"{path}: reached through a symlink"]
    board = board.resolve()
    try:
        rel = path.resolve().relative_to(board)
    except ValueError:
        return [f"{path}: not inside {board}"]
    if not DATAOPS_RE.fullmatch(rel.as_posix()):
        return [f"{rel.as_posix()}: path must be a regular file at <system>/dataops/<YYYYMMDD>/bb_<id>.json"]
    system_key, _, day, filename = rel.parts
    if system_key not in _catalog(systems):
        return [f"{rel.as_posix()}: unknown system {system_key!r}"]
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError) as error:
        return [f"{rel.as_posix()}: unreadable JSON: {error}"]
    if not isinstance(data, dict):
        return [f"{rel.as_posix()}: top-level value must be a JSON object"]
    problems = []
    meta = _system_meta(system_key, systems)
    if verbs._has_secret(data):
        problems.append("record contains unscrubbed secret material")
    if data.get("suite") != DATAOPS_SUITE:
        problems.append(f"suite must be {DATAOPS_SUITE!r}")
    if not isinstance(data.get("run_id"), str) or not ATTEMPT_RE.fullmatch(data["run_id"]) or f"{data['run_id']}.json" != filename:
        problems.append("run_id does not match filename")
    if data.get("system") != meta.get("system"):
        problems.append(f"system must match {meta.get('system')!r}")
    if not isinstance(data.get("machine"), str) or not MACHINE_RE.fullmatch(data["machine"]):
        problems.append("invalid machine label")
    calendar_day = parse_day(day)
    if calendar_day is None or data.get("date") != calendar_day.isoformat():
        problems.append("date does not match a real YYYYMMDD folder")
    for key in ("version", "python", "platform", "started"):
        if not isinstance(data.get(key), str) or not data[key].strip():
            problems.append(f"{key} must be a non-empty string")
    if data.get("execution_profile") not in EXECUTION_PROFILES:
        problems.append(f"execution_profile must be one of {sorted(EXECUTION_PROFILES)}")
    if "native_only" in data and data["native_only"] is not None and data["native_only"] is not False:
        problems.append("native_only must be false or null")
    if data.get("exit_code") != 0 or data.get("timed_out") is not False:
        problems.append("child process did not exit cleanly")
    if not isinstance(data.get("cleanup"), dict) or data["cleanup"].get("status") != "verified":
        problems.append("cleanup.status must be 'verified'")
    if data.get("server") != {"started_here": True, "stop": "stopped"}:
        problems.append("server lifecycle must have started_here=True and stop='stopped'")
    source = data.get("source")
    derived = hashless(data)
    clean = (
        isinstance(source, dict) and isinstance(source.get("commit"), str) and bool(HEX[40].fullmatch(source["commit"]))
        and source.get("dirty") is False and source.get("changed_during_run") is False
    )
    if derived:
        if data["phase"] not in RUN_PHASES:
            problems.append(f"phase must be one of {RUN_PHASES}")
        if "outcome" in data:
            problems.append("a record with a phase carries no outcome")
        if not clean or set(source) != set(HASHLESS_SOURCE):
            problems.append("source must hold exactly a clean commit, dirty and changed_during_run")
        elif isinstance(data.get("engine"), dict) and source["commit"] != data["engine"].get("commit"):
            problems.append("source.commit differs from engine.commit; the engine repository is the producer")
    elif not clean:
        problems.append("source provenance must be a clean commit that did not change during the run")
    problems += engine_problems(data.get("engine"))
    environment = data.get("environment")
    if (not isinstance(environment, dict) or set(environment) != set(ENVIRONMENT)
            or not (environment["cpu"] is None or isinstance(environment["cpu"], str))
            or not all(environment[key] is None or (type(environment[key]) is int and environment[key] >= 0)
                       for key in ("cpus", "memory_bytes"))):
        problems.append("environment must hold cpu, cpus and memory_bytes, each known or null")
    workload = data.get("workload")
    if (not isinstance(workload, dict) or workload.get("dataset") != DATASET or workload.get("table") != TABLE
            or not _names(workload.get("operations"), OPERATIONS) or not _counts(workload.get("clients"))
            or not all(type(workload.get(key)) is int and workload[key] >= minimum
                       for key, minimum in (("range_size", 1), ("calls_per_client", 1), ("warmup_calls_per_client", 0)))):
        return problems + ["workload must name the dataset, table, operations, clients, range size, calls and warm-up calls"]
    points = data.get("points")
    if not isinstance(points, list) or not all(isinstance(point, dict) for point in points):
        return problems + ["points must be a list of objects"]
    check = classify(points, expected_points(workload["operations"], workload["clients"]), workload["calls_per_client"],
                     exit_code=0, timed_out=False)
    for point in points:
        wanted = workload["range_size"] if point.get("operation") in RANGE_OPERATIONS else None
        if point.get("range_size") != wanted:
            check["reasons"].append(f"point {point.get('id')} range size differs from the workload")
    outcome = data.get("outcome")
    declared = derived or (isinstance(outcome, dict) and outcome.get("status") == "verified")
    if not declared or check["reasons"]:
        problems.append("; ".join(check["reasons"] or ["outcome is not verified"]))
    return problems


def _through_symlink(path: Path, board: Path) -> bool:
    """Whether the file, or a folder between it and the board, is a symlink."""
    for part in [path, *path.parents]:
        if part in (board, board.resolve()):
            return False
        if part.is_symlink():
            return True
    return False


def _names(value, known) -> bool:
    return isinstance(value, list) and bool(value) and all(name in known for name in value) and len(set(value)) == len(value)


def _counts(value) -> bool:
    return (isinstance(value, list) and bool(value) and all(type(count) is int and count >= 1 for count in value)
            and len(set(value)) == len(value))


def dataops_candidates(board: Path = BOARD, sources: set[str] | None = None,
                       systems: dict[str, dict] | None = None) -> tuple[list[tuple[tuple, tuple, dict]], list[dict]]:
    """Every valid data-operation record as (comparable slot, age order, page entry), and the excluded files."""
    board = board.resolve()
    known = _catalog(systems)
    found: list[tuple[tuple, tuple, dict]] = []
    excluded: list[dict] = []
    for path in sorted(board.glob("*/dataops/*/*.json")):
        rel = path.relative_to(board).as_posix()
        # A symlink is never read and never listed, so the site has no file to copy for it.
        if path.parts[-4] not in known or (sources is not None and rel not in sources) or _through_symlink(path, board):
            continue
        if problems := validate_dataops(path, board, systems):
            excluded.append({"system": path.parts[-4], "source": rel, "reason": "; ".join(problems)})
            continue
        data = json.loads(path.read_text())
        system_key = path.parts[-4]
        meta = _system_meta(system_key, systems)
        derived = hashless(data)
        slot = (data["system"], data["version"], data["machine"], data["execution_profile"],
                json.dumps(host_identity(data["environment"]), sort_keys=True), json.dumps(data["workload"], sort_keys=True),
                str(data.get("phase") or ""))
        sort_key = (data["started"], data["date"], rel)
        found.append((slot, sort_key, {
            "source": rel, "run_id": data["run_id"], "system": data["system"], "hosted": meta.get("hosted", "no"),
            "tags": list(meta.get("tags", [])),
            "machine": data["machine"], "environment": data["environment"], "execution_profile": data["execution_profile"],
            "commit": data["source"]["commit"],
            **({"phase": data["phase"]} if derived else {}),
            "engine_commit": data["engine"]["commit"], "python": data["python"],
            "date": data["date"], "started": data["started"], "version": data["version"], "workload": data["workload"],
            "points": data["points"],
        }))
    return found, excluded


def newest_per_slot(candidates: list[tuple[tuple, tuple, dict]]) -> list[dict]:
    """The newest data-operation entry of each comparable slot, in slot order."""
    newest: dict[tuple, tuple[tuple, dict]] = {}
    for slot, sort_key, entry in candidates:
        if slot not in newest or sort_key >= newest[slot][0]:
            newest[slot] = (sort_key, entry)
    return [newest[slot][1] for slot in sorted(newest)]


def build_dataops(board: Path = BOARD, sources: set[str] | None = None,
                  systems: dict[str, dict] | None = None) -> tuple[list[dict], list[dict]]:
    """Validated data-operation records, the newest of each comparable configuration, and the excluded files."""
    candidates, excluded = dataops_candidates(board, sources, systems)
    return newest_per_slot(candidates), excluded


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--child-runner" in argv:
        argv.remove("--child-runner")
        return run_child(argv)
    parser = argparse.ArgumentParser(description="Run the point and range data operations on one self-hosted system.")
    parser.add_argument("system", choices=connector_names())
    parser.add_argument("--machine", default=os.environ.get("machine"), help="machine label; defaults to $machine")
    parser.add_argument("--out", type=Path, default=BOARD, help="directory that receives <system>/dataops/")
    parser.add_argument("--operations", help=f"comma-separated subset of {', '.join(OPERATIONS)} (default: all four)")
    parser.add_argument("--clients", help=f"comma-separated client counts (default: {','.join(map(str, DEFAULT_CLIENTS))})")
    parser.add_argument("--range-size", type=int, default=DEFAULT_RANGE_SIZE, help=f"rows per range call (default: {DEFAULT_RANGE_SIZE})")
    parser.add_argument("--calls", type=int, default=DEFAULT_CALLS, help=f"timed calls per client (default: {DEFAULT_CALLS})")
    parser.add_argument("--warmup", type=int, default=DEFAULT_WARMUP, help=f"untimed warm-up calls per client (default: {DEFAULT_WARMUP})")
    parser.add_argument("--deadline-min", type=float, default=DEFAULT_DEADLINE_MIN,
                        help=f"child process deadline in minutes (default: {DEFAULT_DEADLINE_MIN:g})")
    args = parser.parse_args(argv)
    try:
        return run(args.system, args.machine, args.out,
                   operations=args.operations.split(",") if args.operations else None,
                   clients=[int(count) for count in args.clients.split(",")] if args.clients else None,
                   range_size=args.range_size, calls=args.calls, warmup=args.warmup, deadline_min=args.deadline_min)
    except (RunError, ValueError) as error:
        print(f"dataops run failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
