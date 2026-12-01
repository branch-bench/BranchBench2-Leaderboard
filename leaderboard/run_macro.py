"""Run main's agent-workflow scenarios (S1-S6) on one local system, one bounded
child process per scenario, and publish one immutable attempt record each.

From the repository root:
    python -m leaderboard.run_macro <system> --preset mini --machine <label>

Validation comes first: the runner refuses to start, and writes nothing, unless the
sources are committed and the machine, system, tools and port are fit to run. A
campaign always runs all six workflows.

The parent owns the server it starts (never one that already answers on the port
or whose pid file names a live process), a durable recovery journal written
before the child can create anything, the child's deadline, its
termination, the deletion of the run database and the proof that it is gone, and
atomic publication. The child (leaderboard.child, running the engine's
macrobench.runner) provisions a unique bb_<id> database, owns its content
(schema, generated seed data and the workflow) and deletes it; the parent deletes
by the journal when the child cannot. A scenario's outcome
is classified from the evidence the child wrote and how the child ended, never
from its exit code; its cleanup verdict is recorded separately.

Attempts land in <out>/<system>/macro/<YYYYMMDD>/<attempt id>.json and are never
rewritten. The campaign record <out>/<system>/macro/<YYYYMMDD>/campaign_<id>.json
is written before the server starts and rewritten as the campaign proceeds, so an
abort before the first child, a stop failure or an interruption stays visible.
Raw child output (log, e2e stats, Parquet, effective config) stays in
leaderboard/.runs/macro/.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import os
import platform
import secrets
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pyarrow.parquet as pq
from google.protobuf import text_format
from google.protobuf.json_format import MessageToDict

from leaderboard import runtime
from leaderboard.child import run_engine
from leaderboard.connector import Connector, child_environment, connector_names, load_connector, load_system, system_dir, system_identity
from leaderboard.runtime import RunError, engine_provenance, environment, scrub
from leaderboard.validation import BOARD, MACHINE_RE, sha256
from leaderboard.validate_macro import (
    ATTEMPT_RE,
    MACRO_SCHEMA_VERSION,
    MACRO_SUITE,
    PRESETS,
    SCENARIOS,
    classify,
    config_path,
    evidence_summary,
    setup_outcome,
    timings,
    worker_time_bucket,
    workload_digest,
)
from macrobench import task_pb2 as tp
from macrobench.scenarios.base import is_retryable_error

ROOT = runtime.ROOT
CODE_PATHS = runtime.CODE_PATHS
MACRO_RUNS = runtime.RUNS / "macro"
GRACE = 120  # seconds past its runtime cap the child gets to write its result and exit
DEADLINES = {"mini": 30.0, "full": 360.0}  # minutes per scenario, setup included
BRANCH_VERBS = ("BRANCH", "CONNECT", "DELETE", "COMMIT", "DIFF", "SCHEMA_DIFF", "MERGE", "REBASE", "RESET", "REVERT", "LOG")


def effective_config(base: Path, run_id: str) -> tuple[tp.MacroBenchConfig, dict]:
    """The engine's preset bound to this attempt, and the complete normalized workload
    it describes: the same config with the run id cleared. The deprecated backend and
    database_setup fields never reach the child or the identity, whose digest
    identifies the workload across systems. An engine that no longer has the backend
    field (the runner takes the system as an argument) has nothing to clear there."""
    cfg = tp.MacroBenchConfig()
    text_format.Parse(base.read_text(), cfg)
    for deprecated in ("backend", "database_setup"):
        if deprecated in cfg.DESCRIPTOR.fields_by_name:
            cfg.ClearField(deprecated)
    cfg.run_id = run_id
    if not cfg.invariants.disabled:
        cfg.invariants.fail_fast = True
    identity = tp.MacroBenchConfig()
    identity.CopyFrom(cfg)
    identity.run_id = ""
    return cfg, MessageToDict(identity, preserving_proto_field_name=True)


def port_answers(scope: dict) -> bool:
    try:
        with socket.create_connection((scope["host"], int(scope["port"])), timeout=1):
            return True
    except OSError:
        return False


def pid_file(system: str) -> Path:
    """Where the system's start script records the server it launched."""
    return runtime.RUNS / f"{system}.pid"


def pid_alive(system: str) -> bool:
    try:
        pid = int(pid_file(system).read_text().strip())
    except (OSError, ValueError):
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:  # alive, owned by someone else
        return True
    return True


def write_journal(system: str, record: dict) -> None:
    """Private, scoped and durable before the child can create anything."""
    with open(runtime.journal(system), "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as handle:
        json.dump(record, handle)
        handle.flush()
        os.fsync(handle.fileno())


def enrich_e2e_stats(raw: dict, outdir: Path, run_id: str) -> dict:
    """Bridge the engine's output (<run_id>_e2e_stats.json + <run_id>.parquet) into the
    validator's full evidence contract: the parquet rows are classified into expected
    and unexpected failures, their OK seconds and the branch/data time split are
    added, and the engine's own work counters are dropped unless the parquet agrees
    with its status counts."""
    parquet_path = outdir / f"{run_id}.parquet"
    validator_keys = ("work", "worker_errors", "failed_verbs", "commit_ref_fallbacks")
    raw_counts = raw.get("op_status_counts")
    has_ok_seconds = isinstance(raw_counts, dict) and all(
        isinstance(v, dict) and "ok_seconds" in v for v in raw_counts.values()
    )
    if all(k in raw for k in validator_keys) and has_ok_seconds and not parquet_path.is_file():
        return raw

    out = dict(raw)
    if isinstance(out.get("storage"), dict):
        st_copy = dict(out["storage"])
        if isinstance(st_copy.get("samples"), list) and len(st_copy["samples"]) > 400:
            samples = st_copy["samples"]
            st_copy["samples_total_count"] = len(samples)
            step = (len(samples) - 1) / 399.0
            st_copy["samples"] = [samples[round(i * step)] for i in range(400)]
        out["storage"] = st_copy

    status_str = str(out.get("status") or "")
    setup_prob = setup_outcome(out.get("setup") if isinstance(out.get("setup"), dict) else {})
    is_setup_failed = setup_prob is not None or status_str.startswith("setup_failed")

    metrics = dict(out["metrics"]) if isinstance(out.get("metrics"), dict) else {}
    out["metrics"] = metrics

    spine_load = out.get("spine_load")
    spine_attempted = 0
    spine_failed = 0
    if isinstance(spine_load, dict):
        txns = spine_load.get("transactions")
        if isinstance(txns, dict):
            spine_attempted = sum(v for v in txns.values() if type(v) is int and v >= 0)
        f_val = spine_load.get("failures")
        if type(f_val) is int and f_val >= 0:
            spine_failed = f_val

    scenario_key = str(out.get("scenario") or "")
    want_rebase_res = int(metrics.get("schema_conflict_resolved_by_rebase", 0) or 0)
    want_merge_res = int(metrics.get("schema_conflict_resolved_by_merge", 0) or 0)
    resolved_schema_conflicts = want_rebase_res + want_merge_res
    schema_resolved = (
        scenario_key == "dev_agent"
        and resolved_schema_conflicts > 0
        and int(metrics.get("schema_conflict_rebases", resolved_schema_conflicts) or 0) == resolved_schema_conflicts
        and int(metrics.get("rebase_failed", 0) or 0) <= resolved_schema_conflicts
    )
    # S5: the bad deploy drops deploy_log.approved_by, so every routine deploy of
    # the same incident fails on that column until the reset. The window opens at
    # the row that applied the drop and closes at the incident's reset.
    schema_fault_open = False

    ok_latency: dict[str, float] = {}
    pq_counts: dict[str, dict[str, int]] = {}
    fallback_count = 0
    branch_sec = 0.0
    data_sec = 0.0
    spine_sec = 0.0
    pq_spine_attempted = 0
    pq_spine_failed = 0
    pq_batch_merges_ok = 0
    pq_resolved_by_rebase = 0
    pq_resolved_by_merge = 0
    pq_recovered_schema_rebases = 0
    pending_schema_rebases: dict[str, int] = {}
    total_pq_rows = 0
    total_pq_failed = 0
    expected_failed: dict[str, int] = {}
    unexpected_failed: dict[str, int] = {}
    if spine_failed > 0:
        expected_failed["spine"] = int(spine_failed)
    pending_retries: dict[int, list[dict]] = {}
    parquet_ok = False

    if parquet_path.is_file():
        try:
            pf = pq.ParquetFile(parquet_path)
            avail = set(pf.schema_arrow.names)
            want_cols = [
                c
                for c in (
                    "thread_id",
                    "op_name",
                    "status",
                    "ref",
                    "label",
                    "latency",
                    "error_message",
                    "commit_ref_fallback",
                    "sql_query",
                )
                if c in avail
            ]
            if {"op_name", "status", "latency"}.issubset(avail):
                for batch in pf.iter_batches(batch_size=8192, columns=want_cols):
                    cols = batch.to_pydict()
                    n_rows = len(cols.get("op_name", []))
                    t_col = cols.get("thread_id") or [0] * n_rows
                    op_col = cols.get("op_name") or [""] * n_rows
                    st_col = cols.get("status") or [""] * n_rows
                    ref_col = cols.get("ref") or [""] * n_rows
                    lbl_col = cols.get("label") or [""] * n_rows
                    lat_col = cols.get("latency") or [0.0] * n_rows
                    err_col = cols.get("error_message") or [""] * n_rows
                    fb_col = cols.get("commit_ref_fallback") or [False] * n_rows
                    sql_col = cols.get("sql_query") or [""] * n_rows
                    for i in range(n_rows):
                        total_pq_rows += 1
                        tid = int(t_col[i]) if t_col[i] is not None else 0
                        op = str(op_col[i] or "")
                        st = str(st_col[i] or "")
                        ref = str(ref_col[i] or "")
                        lbl = str(lbl_col[i] or "")
                        lat_raw = lat_col[i]
                        lat = (
                            float(lat_raw)
                            if isinstance(lat_raw, (int, float)) and math.isfinite(lat_raw) and lat_raw >= 0
                            else 0.0
                        )
                        err = str(err_col[i] or "")
                        fb = bool(fb_col[i])

                        c_entry = pq_counts.setdefault(op, {"ok": 0, "unsupported": 0, "failed": 0})
                        if st == "OK":
                            c_entry["ok"] += 1
                            ok_latency[op] = ok_latency.get(op, 0.0) + lat
                        elif st == "UNSUPPORTED":
                            c_entry["unsupported"] += 1
                        else:
                            c_entry["failed"] += 1
                            total_pq_failed += 1

                        if fb:
                            fallback_count += 1

                        if scenario_key == "ops_agent":
                            if (
                                op == "EXEC"
                                and lbl == "bad_deploy_ddl"
                                and st == "OK"
                                and "drop column approved_by" in str(sql_col[i] or "").lower()
                            ):
                                schema_fault_open = True
                            elif op == "RESET" and lbl == "pitr_reset":
                                schema_fault_open = False

                        if lbl in ("spine", "spine_update") and op == "EXEC":
                            pq_spine_attempted += 1
                            if st == "FAILED":
                                pq_spine_failed += 1
                        bucket = worker_time_bucket(op, lbl)
                        if bucket == "spine_sec":
                            spine_sec += lat
                        elif bucket == "branch_sec":
                            branch_sec += lat
                        elif bucket == "data_sec":
                            data_sec += lat

                        def _flush_pending(thread_key: int) -> None:
                            q_items = pending_retries.pop(thread_key, None) or []
                            for item in q_items:
                                k = item["label"] if (item["op"] == "EXEC" and item["label"]) else item["op"]
                                unexpected_failed[k] = unexpected_failed.get(k, 0) + 1

                        if op == "API_RETRY_WAIT":
                            q = pending_retries.get(tid)
                            if q and not q[-1]["waited"]:
                                last = q[-1]
                                if lbl in ("", "retry", last["label"], last["op"].lower()):
                                    last["waited"] = True
                                else:
                                    _flush_pending(tid)
                            continue

                        if st == "OK" and op in (*BRANCH_VERBS, "EXEC"):
                            if op == "MERGE" and lbl == "batch_merge":
                                pq_batch_merges_ok += 1
                            s4_key = ref or f"tid:{tid}"
                            if op == "REBASE" and lbl == "dev_rebase_retry" and pending_schema_rebases.get(s4_key) == 1:
                                pending_schema_rebases.pop(s4_key, None)
                                pq_resolved_by_rebase += 1
                                pq_recovered_schema_rebases += 1
                            elif op == "MERGE" and lbl == "spine_merge_retry" and pending_schema_rebases.get(s4_key) == 2:
                                pending_schema_rebases.pop(s4_key, None)
                                pq_resolved_by_merge += 1
                                pq_recovered_schema_rebases += 2
                            elif op in ("REBASE", "MERGE", "DELETE") and s4_key in pending_schema_rebases:
                                unexpected_failed["REBASE"] = unexpected_failed.get(
                                    "REBASE", 0
                                ) + pending_schema_rebases.pop(s4_key, 0)
                            q = pending_retries.get(tid)
                            if q:
                                if all(
                                    item["waited"]
                                    and item["op"] == op
                                    and (not item["label"] or not lbl or item["label"] == lbl)
                                    and (not item["ref"] or not ref or item["ref"] == ref)
                                    for item in q
                                ):
                                    expected_failed["retry"] = expected_failed.get("retry", 0) + len(q)
                                    pending_retries.pop(tid, None)
                                else:
                                    _flush_pending(tid)
                            continue

                        if st == "UNSUPPORTED":
                            _flush_pending(tid)
                            continue

                        if st == "FAILED" and op in (*BRANCH_VERBS, "EXEC"):
                            if lbl in ("spine", "spine_update"):
                                _flush_pending(tid)
                                if op == "EXEC":
                                    expected_failed["spine"] = max(expected_failed.get("spine", 0), pq_spine_failed)
                                continue
                            if lbl == "invariant":
                                _flush_pending(tid)
                                expected_failed["invariant"] = expected_failed.get("invariant", 0) + 1
                                continue
                            if is_retryable_error(err):
                                q = pending_retries.get(tid)
                                if q and (
                                    not q[-1]["waited"]
                                    or q[-1]["op"] != op
                                    or (q[-1]["label"] and lbl and q[-1]["label"] != lbl)
                                    or (q[-1]["ref"] and ref and q[-1]["ref"] != ref)
                                ):
                                    _flush_pending(tid)
                                pending_retries.setdefault(tid, []).append(
                                    {"op": op, "ref": ref, "label": lbl, "waited": False}
                                )
                                continue
                            if op == "REBASE" and "schema conflict" in err.lower() and schema_resolved:
                                _flush_pending(tid)
                                s4_key = ref or f"tid:{tid}"
                                if lbl == "dev_rebase":
                                    prev = pending_schema_rebases.pop(s4_key, 0)
                                    if prev:
                                        unexpected_failed["REBASE"] = unexpected_failed.get("REBASE", 0) + prev
                                    pending_schema_rebases[s4_key] = 1
                                    continue
                                if lbl == "dev_rebase_retry" and pending_schema_rebases.get(s4_key) == 1:
                                    pending_schema_rebases[s4_key] = 2
                                    continue
                            if (
                                op == "EXEC"
                                and lbl == "deploy"
                                and schema_fault_open
                                and "approved_by" in err.lower()
                                and any(
                                    tok in err.lower()
                                    for tok in (
                                        "unknown column",
                                        "does not exist",
                                        "no such column",
                                        "not found",
                                        "invalid identifier",
                                    )
                                )
                            ):
                                _flush_pending(tid)
                                expected_failed["schema_fault_deploy"] = (
                                    expected_failed.get("schema_fault_deploy", 0) + 1
                                )
                                continue
                            _flush_pending(tid)
                            key = lbl if (op == "EXEC" and lbl) else op
                            unexpected_failed[key] = unexpected_failed.get(key, 0) + 1

                for tid_rem in list(pending_retries):
                    for item in pending_retries.pop(tid_rem, ()):
                        key = item["label"] if (item["op"] == "EXEC" and item["label"]) else item["op"]
                        unexpected_failed[key] = unexpected_failed.get(key, 0) + 1
                for unrec_cnt in pending_schema_rebases.values():
                    unexpected_failed["REBASE"] = unexpected_failed.get("REBASE", 0) + unrec_cnt
                pending_schema_rebases.clear()
                if (
                    schema_resolved
                    and pq_recovered_schema_rebases > 0
                    and pq_resolved_by_rebase == want_rebase_res
                    and pq_resolved_by_merge == want_merge_res
                ):
                    expected_failed["schema_conflict_rebase"] = pq_recovered_schema_rebases
                elif pq_recovered_schema_rebases > 0:
                    unexpected_failed["REBASE"] = unexpected_failed.get("REBASE", 0) + pq_recovered_schema_rebases
                parquet_ok = True
        except Exception:
            parquet_ok = False

    counts = out.get("op_status_counts")
    if parquet_ok and isinstance(counts, dict):
        for op, entry in counts.items():
            if not isinstance(entry, dict):
                parquet_ok = False
                break
            pq_c = pq_counts.get(op, {"ok": 0, "unsupported": 0, "failed": 0})
            for k in ("ok", "unsupported", "failed"):
                if type(entry.get(k)) is int and entry[k] != pq_c.get(k, 0):
                    parquet_ok = False
                    break
            if not parquet_ok:
                break
        for op, pq_c in pq_counts.items():
            if op not in counts and sum(pq_c.values()) > 0:
                parquet_ok = False
                break
        if type(out.get("failed_operations")) is int and out["failed_operations"] != total_pq_failed:
            parquet_ok = False
    elif not is_setup_failed:
        parquet_ok = False

    if not parquet_ok and not (is_setup_failed and not counts):
        for k in ("work", "failed_verbs", "commit_ref_fallbacks"):
            out.pop(k, None)
        return out

    if isinstance(counts, dict):
        new_counts = {}
        for op, entry in counts.items():
            if isinstance(entry, dict):
                e_copy = dict(entry)
                e_copy["ok_seconds"] = round(ok_latency.get(op, 0.0), 6)
                new_counts[op] = e_copy
            else:
                new_counts[op] = entry
        out["op_status_counts"] = new_counts

    out["commit_ref_fallbacks"] = int(fallback_count)

    if "worker_time" not in out and total_pq_rows > 0:
        out["worker_time"] = {
            "branch_sec": round(branch_sec, 6),
            "data_sec": round(data_sec, 6),
            "total_sec": round(branch_sec + data_sec, 6),
            "spine_sec": round(spine_sec, 6),
        }

    spine_attempted = max(spine_attempted, pq_spine_attempted)
    spine_failed = max(spine_failed, pq_spine_failed)
    if spine_attempted > 0 or spine_failed > 0:
        metrics.setdefault("spine_attempted", int(spine_attempted))
        metrics.setdefault("spine_failed", int(spine_failed))
    if spine_failed > 0:
        expected_failed["spine"] = int(spine_failed)

    if "failed_verbs" not in out:
        out["failed_verbs"] = {"expected": expected_failed, "unexpected": unexpected_failed}

    return out


def run_child_runner(argv: list[str]) -> int:
    """The child: provision the attempt's database, run the engine's scenario on it,
    delete it. The parent reads the evidence the engine wrote."""
    from macrobench import runner as engine

    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--system", required=True)
    parser.add_argument("--config", required=True)
    known, engine_argv = parser.parse_known_args(argv)
    config = tp.MacroBenchConfig()
    text_format.Parse(Path(known.config).read_text(), config)
    run_engine(known.system, config.run_id,
               lambda target, name: engine.run(["--config", known.config, *engine_argv], target=target, system_name=name))
    return 0


def launch_child(system: str, config: Path, outdir: Path, deadline_sec: int, env: dict[str, str]) -> dict:
    """Run the child with its runtime cap and the system's allowlisted environment;
    scrub its output in memory before writing it to disk."""
    log = outdir / "runner.log"
    raw = ""
    try:
        process = subprocess.run(
            [sys.executable, "-m", "leaderboard.run_macro", "--child-runner", "--system", system,
             "--config", str(config),
             "--outdir", str(outdir), "--no-progress", "--max-runtime-sec", str(deadline_sec)],
            cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace",
            timeout=deadline_sec + GRACE, env=env)
        raw = process.stdout or ""
        exit_code, ended = process.returncode, "exited"
    except subprocess.TimeoutExpired as e:
        out = e.stdout or b""
        raw = out.decode(errors="replace") if isinstance(out, bytes) else out
        exit_code, ended = None, "killed"
    finally:
        try:
            with open(log, "w", opener=lambda path, flags: os.open(path, flags, 0o600)) as handle:
                handle.write(scrub(raw))
        except OSError:
            pass
    return {"exit_code": exit_code, "ended": ended, "error": None, "deadline_sec": deadline_sec, "log_tail": log_tail(outdir)}


def log_tail(outdir: Path) -> str:
    try:
        return scrub("\n".join((outdir / "runner.log").read_text(errors="replace").splitlines()[-25:]))[-3000:]
    except OSError:
        return ""


def read_evidence(outdir: Path, run_id: str) -> tuple[dict | None, list[str]]:
    path = outdir / f"{run_id}_e2e_stats.json"
    if not path.is_file():
        return None, []
    try:
        raw = json.loads(path.read_text())
    except (OSError, ValueError) as e:
        return None, [f"the child's result is unreadable: {scrub(str(e))[:200]}"]
    if not isinstance(raw, dict) or raw.get("run_id") != run_id:
        return None, ["the child's result does not belong to this attempt"]
    return evidence_summary(enrich_e2e_stats(raw, outdir, run_id)), []


def verified_cleanup(system: str, server: Connector) -> dict:
    """Delete what the journal names and prove it is gone. The journal is deleted
    only after that proof, so it survives a failed delete, a database that is still
    there, and a check that could not run."""
    path = runtime.journal(system)
    if not path.exists():
        return {"status": "verified", "detail": "no journal, nothing to delete"}
    try:
        with runtime.bounded(runtime.VENDOR_TIMEOUT, "cleanup"):
            record = json.loads(path.read_text())
            if record.get("scope") != server.scope():
                raise RunError("the recovery journal names a different or missing target scope; restore its target before retrying")
            name = record.get("name")
            if not isinstance(name, str) or not ATTEMPT_RE.fullmatch(name):
                raise RunError("the recovery journal has an invalid resource name")
            try:
                server.delete(name)
            except Exception as e:
                return {"status": "failed", "detail": f"delete failed, journal kept: {scrub(str(e))[:300]}"}
            present = server.exists(name)
    except Exception as e:
        return {"status": "unknown", "detail": f"could not verify deletion, journal kept: {scrub(str(e))[:300]}"}
    if present:
        return {"status": "failed", "detail": f"{name} still exists after delete; journal kept for recovery"}
    path.unlink()
    return {"status": "verified", "detail": f"{name} deleted and absent"}


def write_json(path: Path, payload: dict) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    try:
        tmp.write_text(json.dumps(payload, indent=1) + "\n")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return path


def source_digest(snapshot: dict) -> str:
    """One digest for the exact source state, committed or not, normalized relative to the repository root."""
    root = ROOT.resolve()
    items = sorted(
        (Path(k).resolve().relative_to(root).as_posix()
         if Path(k).is_absolute() and Path(k).resolve().is_relative_to(root) else Path(k).as_posix(), v)
        for k, v in snapshot["files"].items()
    )
    return hashlib.sha256(json.dumps(items).encode()).hexdigest()


def provenance(snapshot: dict, env: dict) -> dict:
    exec_profile = os.environ.get("DBFORK_EXECUTION_PROFILE") or "local_single_host"
    return {
        "source": {"commit": snapshot["commit"], "dirty": bool(snapshot["status"].strip()),
                   "changed_during_run": runtime.source_snapshot(CODE_PATHS) != snapshot, "source_sha256": source_digest(snapshot)},
        "lock_sha256": snapshot["files"][str(ROOT / "uv.lock")],
        "engine": engine_provenance(),
        "python": platform.python_version(),
        "platform": f"{platform.system()} {platform.release()} {platform.machine()}",
        "environment": env,
        "execution_profile": exec_profile,
    }


def attempt(system: str, server: Connector, key: str, campaign: dict, snapshot: dict, env: dict, deadline_min: float,
            out: Path, identity: dict, version: str, child_env: dict[str, str]) -> tuple[Path, dict]:
    """One scenario: journal, bounded child, evidence, verified cleanup, publication.
    Once the journal exists, cleanup runs and an attempt is published on every path,
    including a child that could not be started and an interruption."""
    run_id = f"bb_{secrets.token_hex(4)}"
    outdir = MACRO_RUNS / run_id
    outdir.mkdir(parents=True)
    base = config_path(key, campaign["preset"])
    cfg, effective = effective_config(base, run_id)
    config_file = outdir / "config.textproto"
    config_file.write_text(text_format.MessageToString(cfg))
    if (leftover := verified_cleanup(system, server))["status"] != "verified":
        raise RunError(f"cannot delete what an earlier run left behind: {leftover['detail']}")
    if hasattr(server, "capture_prev_method"):
        server.capture_prev_method()
    write_journal(system, {"run_id": run_id, "name": run_id, "scope": server.scope()})
    started = dt.datetime.now(dt.UTC)
    deadline_sec = int(deadline_min * 60)
    print(f"{SCENARIOS[key]}: attempt {run_id}, deadline {deadline_min:g} min", flush=True)
    child, evidence, problems = None, None, []
    try:
        child = launch_child(system, config_file, outdir, deadline_sec, child_env)
        evidence, problems = read_evidence(outdir, run_id)
    except KeyboardInterrupt:  # recorded here; the campaign re-raises once the attempt is on file
        child = {"exit_code": None, "ended": "interrupted", "error": None, "deadline_sec": deadline_sec, "log_tail": log_tail(outdir)}
    except Exception as e:
        if child is None:  # the child never ran
            child = {"exit_code": None, "ended": "launch_failed", "error": f"{type(e).__name__}: {scrub(str(e))[:300]}",
                     "deadline_sec": deadline_sec, "log_tail": log_tail(outdir)}
        else:  # it ran, but its result cannot be read
            evidence, problems = None, [f"the child's result could not be read: {type(e).__name__}: {scrub(str(e))[:200]}"]
    cleanup = verified_cleanup(system, server)
    status, reasons = classify(evidence, child, allow_native_only=bool(campaign.get("native_only", False)))
    elapsed, setup = timings(evidence)
    payload = {
        "schema_version": MACRO_SCHEMA_VERSION,
        "suite": MACRO_SUITE,
        "attempt_id": run_id,
        "campaign": campaign,
        **identity,
        "scenario": key,
        "date": started.date().isoformat(),
        "machine": campaign["machine"],
        "version": version,
        "outcome": {"status": status, "reasons": problems + reasons, "elapsed_sec": elapsed, "setup_sec": setup,
                    "completion_sec": elapsed if status == "verified" else None},
        "cleanup": cleanup,
        "child": child,
        "evidence": evidence,
        **provenance(snapshot, env),
        "config": {"preset": campaign["preset"], "base_config_sha256": sha256(base), "config_sha256": workload_digest(effective),
                   "effective": effective},
    }
    path = write_json(out / system / "macro" / started.strftime("%Y%m%d") / f"{run_id}.json", payload)
    print(f"{SCENARIOS[key]}: {status} ({'; '.join(payload['outcome']['reasons']) or 'all required work verified'}); "
          f"cleanup {cleanup['status']}; {path}", flush=True)
    return path, payload


def run(system: str, preset: str, keys: list[str], machine: str, out: Path, deadline_min: float, *,
        allow_hosted: bool = False, native_only: bool = False) -> int:
    if not MACHINE_RE.fullmatch(machine or ""):
        raise RunError(f"machine label {machine!r} must match {MACHINE_RE.pattern}")
    if not math.isfinite(deadline_min) or deadline_min <= 0:
        raise RunError("--deadline-min must be finite and greater than zero")
    if not native_only and os.environ.get("DBFORK_NATIVE_ONLY", "").lower() in ("1", "true", "yes"):
        raise RunError("DBFORK_NATIVE_ONLY is set; unset it so every run uses the standard benchmark mode")
    server, sysdir = load_connector(system), system_dir(system)
    meta = load_system(system)
    is_hosted = meta["hosted"] == "yes"
    if is_hosted and not allow_hosted:
        raise RunError("agent workflows run only on local systems")
    if is_hosted:
        missing_keys = [key for key in meta["credentials"] if not os.environ.get(key)]
        if missing_keys:
            raise RunError(f"{system} requires {', '.join(missing_keys)} in the environment")
        if server.needs_psql and shutil.which("psql") is None:
            raise RunError("psql is not on PATH")
    for key in keys:
        if not config_path(key, preset).is_file():
            raise RunError(f"no {preset} preset for {key}")
    snapshot = runtime.source_snapshot(CODE_PATHS)
    if snapshot["status"].strip():
        raise RunError("the working tree has uncommitted changes; commit them first, so every result names the code that produced it")
    if not is_hosted:
        if port_answers(server.scope()):
            raise RunError(f"a server already answers on {server.scope()['host']}:{server.scope()['port']}; "
                           "this runner only benchmarks servers it starts, so stop it first")
        if pid_alive(system):
            raise RunError(f"{pid_file(system)} names a live process this runner did not start; stop it or remove the stale file")
    os.environ.setdefault("PGCONNECT_TIMEOUT", "10")
    MACRO_RUNS.mkdir(parents=True, exist_ok=True)
    env = environment()
    started = dt.datetime.now(dt.UTC)
    campaign = {"id": secrets.token_hex(4), "preset": preset, "scenarios": keys, "machine": machine,
                "started": started.isoformat(timespec="seconds"),
                **({"native_only": True} if native_only else {})}
    record = {"schema_version": MACRO_SCHEMA_VERSION, "suite": MACRO_SUITE, "record": "campaign", **campaign,
              "system": meta["system"], "finished": None, "aborted": None, "server": {"started_here": False, "stop": "pending"},
              "attempts": {}, "version": None, **provenance(snapshot, env)}
    record_path = out / system / "macro" / started.strftime("%Y%m%d") / f"campaign_{campaign['id']}.json"
    identity = system_identity(meta)
    child_env = child_environment(
        meta, server, PYTHON=sys.executable, DBFORK_STATE_DIR=str(runtime.RUNS),
        **({"DBFORK_NATIVE_ONLY": "1"} if native_only else {}),
    )
    published: list[dict] = []
    abort = None
    print(f"campaign {campaign['id']}: {preset} preset, {len(keys)} workflows on {meta['system']}", flush=True)
    write_json(record_path, record)  # the campaign exists before any server or database does
    with runtime.catch_sigterm():
        try:
            if is_hosted:
                server.preflight()
            else:
                try:
                    runtime.start_server(sysdir, child_env)
                finally:  # start may have launched the server and then failed its check
                    record["server"]["started_here"] = pid_file(system).exists()
                if server.needs_psql and shutil.which("psql") is None:
                    raise RunError("psql is not on PATH")
            record["version"] = server.version()
            for key in keys:
                _, payload = attempt(system, server, key, campaign, snapshot, env, deadline_min, out, identity,
                                     record["version"], child_env)
                published.append(payload)
                record["attempts"][key] = payload["attempt_id"]
                write_json(record_path, record)
                if payload["child"]["ended"] == "interrupted":
                    raise KeyboardInterrupt
                if payload["cleanup"]["status"] != "verified":
                    abort = f"stopped after {SCENARIOS[key]}: cleanup {payload['cleanup']['status']}"
                    break
        except KeyboardInterrupt:
            abort = "interrupted"
            raise
        except Exception as e:
            abort = f"{type(e).__name__}: {(scrub(str(e)).splitlines() or [''])[0][:300]}" if not isinstance(e, RunError) else str(e)
        finally:
            if record["server"]["started_here"]:
                try:
                    with runtime.bounded(runtime.STOP_TIMEOUT, "server stop"):
                        if not runtime.lifecycle(sysdir, "stop", child_env):
                            raise RunError(f"{system}: the server did not stop")
                    record["server"]["stop"] = "stopped"
                except Exception as e:
                    record["server"]["stop"] = "failed"
                    abort = abort or f"server stop failed: {scrub(str(e))[:200]}"
            else:
                record["server"]["stop"] = "not_started"
            record["aborted"] = abort
            record["finished"] = dt.datetime.now(dt.UTC).isoformat(timespec="seconds")
            record["source"]["changed_during_run"] = runtime.source_snapshot(CODE_PATHS) != snapshot
            write_json(record_path, record)
            if abort:
                print(f"campaign {campaign['id']} aborted: {abort}", file=sys.stderr, flush=True)
    outcomes = [p["outcome"]["status"] for p in published]
    print(f"campaign {campaign['id']}: {len(published)} of {len(keys)} attempted, "
          f"{outcomes.count('verified')} verified, {len(keys) - len(published)} not run; {record_path}", flush=True)
    return 0 if not abort and len(published) == len(keys) and all(o == "verified" for o in outcomes) else 1


def main() -> int:
    if "--child-runner" in sys.argv:
        child_argv = [arg for arg in sys.argv[1:] if arg != "--child-runner"]
        return run_child_runner(child_argv)
    parser = argparse.ArgumentParser(description="Run the agent-workflow scenarios on one local or hosted system.")
    parser.add_argument("system", choices=connector_names())
    parser.add_argument("--preset", choices=sorted(PRESETS), default="mini",
                        help="mini: the upstream mini workloads, minutes per system, never published; full: the standard workloads, hours per system")
    parser.add_argument("--machine", default=os.environ.get("machine"), help="machine label; defaults to $machine")
    parser.add_argument("--out", type=Path, default=BOARD, help="directory that receives <system>/macro/")
    parser.add_argument("--deadline-min", type=float, help="per-scenario bound on setup and workflow "
                        f"(defaults: {', '.join(f'{k} {v:g}' for k, v in DEADLINES.items())})")
    parser.add_argument("--allow-hosted", action="store_true",
                        help="allow running agent-workflow scenarios against a hosted system (e.g., neon)")
    parser.add_argument("--native-only", action="store_true",
                        help="run with DBFORK_NATIVE_ONLY=1 using native operations only (no simulated operations)")
    args = parser.parse_args()
    try:
        return run(args.system, args.preset, list(SCENARIOS), args.machine, args.out,
                   args.deadline_min or DEADLINES[args.preset],
                   allow_hosted=args.allow_hosted, native_only=args.native_only)
    except RunError as e:
        print(f"run failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
