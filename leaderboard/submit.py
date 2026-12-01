"""Launch detached EC2 benchmark workers and collect their results from this Mac.

From the repository root, on the controller Mac:
    uv run --frozen python -m leaderboard.submit start alpha [--dry-run]
    uv run --frozen python -m leaderboard.submit start prod [--dry-run]
    uv run --frozen python -m leaderboard.submit status <batch>
    uv run --frozen python -m leaderboard.submit collect <batch> [--wait]

An operator starts these commands by hand. No workflow calls them, and they start no workflow.

One batch measures every selected system at one commit: the head of `main` of the public
BranchBench2 repository when `start` runs. Each system gets its own fresh worker,
and all workers run at the same time in detached sessions on EC2. Once `start` returns,
each worker runs on its own timeout and VM shutdown timer, independent of this Mac's
network, sleep state, or local process lifetime. Records stay on the worker until
`collect` pulls them (before the VM shutdown timer fires).

    alpha   t3a.xlarge, 4 vCPU, 64 GiB data disk     measure.py --phase alpha --lane micro --smoke
    prod    c8i.4xlarge, 16 vCPU, 500 GiB data disk   measure.py --phase prod --lane all

Database code runs only on a worker. A worker has no instance profile, so it holds no AWS
credential. This Mac reads the measured commit as Git objects. It never checks that commit
out, imports it or runs it.

`collect` pulls finished workers' records over SSH and uploads them with its AWS profile.
Every object is created with If-None-Match; if an earlier interrupted `collect` of the same
batch already uploaded byte-identical content, it is accepted without replacing anything:

    runs/manual/<batch>/<system>/<relative-file>     the records, first
    completed/manual/<batch>/<system>.json           the marker, last: {phase, system, meta, engine_sha, files}

<batch> is uuid.uuid4().hex. A system gets its marker only when measure.py ended with exit
code 0, every pulled JSON file is a record of that system, and every upload succeeded. A
system without a marker never reaches the site. It does not stop the other systems.

leaderboard.aws_runner creates and removes each worker with its own key pair and security
group. Their tags prove ownership before a removal. `collect` removes each worker once it
has finished and leaves still-running workers untouched.

Exit codes:
    0     every selected worker started (`start`), status checked (`status`), or every
          finished worker published and removed with no failures (`collect`)
    1     at least one worker failed launch, measurement, upload, or removal
    2     the request was refused before launch or the batch manifest could not be loaded
    130   interrupted locally (already-detached EC2 workers are left running)
"""

from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import functools
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from leaderboard import aws_runner, runtime
from leaderboard.aws_runner import AwsCli, AwsError, DaplabIdentity

ENGINE_URL = "https://github.com/branch-bench/BranchBench2.git"
ENGINE_REF = "refs/heads/main"
MEASURE_SCRIPT = "scripts/ci/measure.py"
REFERENCE_SYSTEMS = ("chronos", "dolt", "dolt_mysql", "file_copy", "matrixone", "seekdb")
SYSTEM_KEY_RE = re.compile(r"[a-z][a-z0-9_]*")
DEFAULT_PROFILE = "daplab"
DEFAULT_PROJECT = "db-forking"
DEFAULT_OWNER = "ik2619"
DEFAULT_ACCOUNT = "920736616554"
REGION = aws_runner.DEFAULT_REGION
ROOT_GB = aws_runner.DEFAULT_ROOT_GB
# Paths on a worker. The run-benchmarks workflow of BranchBench2 uses the same paths.
REPO = "/home/ubuntu/BranchBench2"
BOARD = "/home/ubuntu/board"
REMOTE_SCRIPT = "/home/ubuntu/run-benchmark.sh"
REMOTE_LOG = "/home/ubuntu/worker.log"
REMOTE_PID = "/home/ubuntu/worker.pid"
REMOTE_EXIT = "/home/ubuntu/worker.exit"
# aws_runner.bootstrap_user_data mounts the data volume here and creates this file last.
BOOT_MOUNT = "/mnt/nvme"
READY_FILE = aws_runner.WORKER_READY_FILE
BOOT_TIMEOUT_SEC = 900
BOOT_POLL_SEC = 10
PROBE_TIMEOUT_SEC = 45
DEFAULT_POLL_SEC = 60
STATUS_LIFETIME_MIN = 5
LAUNCH_LIFETIME_MIN = 30
# A worker powers off this long after the deadline of measure.py, whatever else happens.
SHUTDOWN_MARGIN_MIN = 45
GIT_TIMEOUT_SEC = 120
MANIFEST_VERSION = 1
TERMINAL_EC2_STATES = frozenset({"stopped", "stopping", "shutting-down", "terminated"})

Spawn = Callable[..., subprocess.Popen]


class SubmitError(RuntimeError):
    """The batch or one system cannot continue. The message tells the operator why."""


# A problem of one system. It ends that system and leaves the other systems alone.
EXPECTED_ERRORS = (SubmitError, AwsError, OSError, subprocess.SubprocessError)


@dataclass(frozen=True)
class Phase:
    """The hardware and the workload of one run phase, as in the run-benchmarks workflow."""

    instance_type: str
    vcpus: int
    data_gb: int
    deadline_min: int  # the worker stops measure.py after this time
    workload: tuple[str, ...]  # arguments of measure.py


LANES = ("all", "micro", "macro", "dataops")
PHASES = {
    "alpha": Phase("t3a.xlarge", 4, 64, 300, ("--phase", "alpha", "--lane", "micro", "--smoke")),
    "prod": Phase("c8i.4xlarge", 16, 500, 600, ("--phase", "prod", "--lane", "all")),
}


@dataclass(frozen=True)
class Plan:
    """What every worker of one batch shares."""

    phase: str
    engine_url: str
    engine_sha: str
    systems: dict[str, dict]  # system key -> its system.json at engine_sha, in launch order
    identity: DaplabIdentity
    bucket: str
    ssh_cidr: str
    workload: tuple[str, ...] = ()

    @property
    def effective_workload(self) -> tuple[str, ...]:
        return self.workload or PHASES[self.phase].workload

    @property
    def machine(self) -> str:
        """The machine label of every record. The workflow uses the same label for this hardware."""
        return f"aws-{self.phase}-{PHASES[self.phase].instance_type}-{REGION}"


@dataclass(frozen=True)
class Probe:
    """Short status snapshot of one detached EC2 worker."""

    ec2_state: str
    public_ip: str
    finished: bool
    exit_code: int | None
    alive: bool
    files: int
    log_tail: str
    probe_error: str


def say(who: str, message: str) -> None:
    sys.stdout.write(f"[{who}] {message}\n")
    sys.stdout.flush()


# --- manifest & lock --------------------------------------------------------


def batches_dir(runs_dir: Path) -> Path:
    return runs_dir / "batches"


def manifest_path(runs_dir: Path, batch: str) -> Path:
    return batches_dir(runs_dir) / f"{batch}.json"


@contextmanager
def batch_lock(runs_dir: Path, batch: str) -> Iterator[None]:
    """Prevent two local submit processes from mutating the same batch at once."""
    path = batches_dir(runs_dir) / f"{batch}.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+") as fh:
        try:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SubmitError(f"another submit process is already operating on batch {batch}") from None
        try:
            yield
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def save_manifest(manifest: dict[str, Any], runs_dir: Path) -> Path:
    path = manifest_path(runs_dir, str(manifest["batch"]))
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2, sort_keys=True)
        fh.write("\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)
    return path


def load_manifest(runs_dir: Path, batch_ref: str) -> dict[str, Any]:
    """Load one batch manifest by full 32-hex id or unique prefix."""
    ref = batch_ref.strip().lower()
    if not re.fullmatch(r"[0-9a-f]{4,32}", ref):
        raise SubmitError(f"invalid batch id or prefix {batch_ref!r}")
    directory = batches_dir(runs_dir)
    if not directory.is_dir():
        raise SubmitError(f"no saved batch manifests in {directory}")
    exact = directory / f"{ref}.json"
    matches = [exact] if exact.is_file() else sorted(p for p in directory.glob(f"{ref}*.json") if p.is_file())
    if not matches:
        raise SubmitError(f"no batch manifest matches {batch_ref!r} in {directory}")
    if len(matches) > 1:
        names = ", ".join(p.stem for p in matches)
        raise SubmitError(f"batch prefix {batch_ref!r} is ambiguous: {names}")
    try:
        data = json.loads(matches[0].read_text(encoding="utf-8"))
    except (OSError, ValueError) as problem:
        raise SubmitError(f"cannot read batch manifest {matches[0]}: {problem}") from None
    if not isinstance(data, dict) or not isinstance(data.get("workers"), dict):
        raise SubmitError(f"batch manifest {matches[0]} is malformed")
    if data.get("version") != MANIFEST_VERSION:
        raise SubmitError(f"unsupported manifest version {data.get('version')!r} in {matches[0]}")
    return data


def plan_from_manifest(manifest: dict[str, Any]) -> Plan:
    ident = manifest["identity"]
    identity = DaplabIdentity(ident["project"], ident["owner"], ident["account_id"])
    phase = manifest["phase"]
    return Plan(
        phase=phase,
        engine_url=manifest["engine_url"],
        engine_sha=manifest["engine_sha"],
        systems=dict(manifest["systems"]),
        identity=identity,
        bucket=manifest["bucket"],
        ssh_cidr=manifest["ssh_cidr"],
        workload=tuple(manifest.get("workload") or PHASES[phase].workload),
    )


def shutdown_deadline_utc(manifest: dict[str, Any]) -> str:
    """Estimated UTC timestamp when worker VMs auto-poweroff and delete uncollected records."""
    started = str(manifest.get("started_at") or "")
    phase = PHASES.get(str(manifest.get("phase") or ""))
    if not started or phase is None:
        return ""
    try:
        origin = dt.datetime.fromisoformat(started)
    except ValueError:
        return ""
    deadline = origin + dt.timedelta(minutes=phase.deadline_min + SHUTDOWN_MARGIN_MIN)
    return deadline.astimezone(dt.UTC).isoformat(timespec="seconds")


# --- plan -------------------------------------------------------------------


def git(*args: str) -> str:
    try:
        result = subprocess.run(["git", *args], capture_output=True, text=True, timeout=GIT_TIMEOUT_SEC)
    except subprocess.TimeoutExpired:
        raise SubmitError(f"git {args[0]} passed its {GIT_TIMEOUT_SEC} s deadline") from None
    if result.returncode != 0:
        raise SubmitError(f"git {' '.join(args)} failed: {result.stderr.strip() or f'exit {result.returncode}'}")
    return result.stdout


def read_engine(url: str, phase: str, systems: list[str], scratch: Path,
                workload: tuple[str, ...] = ()) -> tuple[str, dict[str, dict]]:
    """The commit that `main` of the engine names now, and the system.json of each system there.

    `scratch` receives a bare repository with that one commit. Nothing is checked out,
    so no file of the commit can run on this machine.
    """
    sha = git("ls-remote", url, ENGINE_REF).split("\t")[0].strip()
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise SubmitError(f"{url} has no {ENGINE_REF}")
    repository = ["--git-dir", str(scratch)]
    git("init", "--quiet", "--bare", str(scratch))
    git(*repository, "fetch", "--quiet", "--depth", "1", url, sha)
    effective = workload or PHASES[phase].workload
    flags = [argument for argument in effective if argument.startswith("--")]
    measure = git(*repository, "show", f"{sha}:{MEASURE_SCRIPT}")
    missing = [flag for flag in flags if flag not in measure]
    if "dataops" in effective and '"dataops"' not in measure:
        missing.append("--lane dataops")
    if missing:
        raise SubmitError(f"{MEASURE_SCRIPT} at {sha[:12]} does not know {', '.join(missing)}; "
                          f"{phase} needs a commit on {ENGINE_REF} that does")
    meta = {}
    for system in systems:
        package = f"{sha}:dblib/systems/{system}"
        try:
            meta[system] = json.loads(git(*repository, "show", f"{package}/system.json"))
            git(*repository, "cat-file", "-e", f"{package}/connector.py")
        except (SubmitError, ValueError):
            raise SubmitError(f"{system} is not a system package with a connector at {sha[:12]}") from None
        if not isinstance(meta[system], dict) or meta[system].get("hosted") != "no":
            raise SubmitError(f"{system} is not a self-hosted system at {sha[:12]}; a worker holds no service credential")
    return sha, meta


def stack_name(phase: str, batch: str, system: str) -> str:
    """The aws_runner stack of one worker. It owns exactly the resources of that worker."""
    return f"manual-{phase}-{batch[:12]}-{system.replace('_', '-')}"


def measure_command(plan: Plan, system: str) -> list[str]:
    return ["uv", "run", "--frozen", "python", MEASURE_SCRIPT, "--system", system, *plan.effective_workload,
            "--output", BOARD, "--machine", plan.machine]


def worker_script(plan: Plan, system: str) -> str:
    """What one detached worker runs. Records exit 0 only after the measured command returns 0."""
    phase = PHASES[plan.phase]
    data_dir = ("import sys; from dblib.connector import load_connector; "
                'print(load_connector(sys.argv[1]).scope()["data_dir"])')
    return "\n".join([
        "set -euxo pipefail",
        'export PATH="$HOME/.local/bin:$PATH"',
        # Every exit before the measured command finishes (setup error or SIGTERM) records failure (1).
        "status=1",
        "write_exit() {",
        f'  printf "%s\\n" "$status" > {REMOTE_EXIT}.part',
        f"  mv {REMOTE_EXIT}.part {REMOTE_EXIT}",
        "}",
        "trap write_exit EXIT",
        f'printf "%s\\n" "$$" > {REMOTE_PID}.part',
        f"mv {REMOTE_PID}.part {REMOTE_PID}",
        # This timer ends the VM when every other path fails.
        f"sudo -n /sbin/shutdown -P +{phase.deadline_min + SHUTDOWN_MARGIN_MIN}",
        f'test "$(nproc)" -eq {phase.vcpus}',
        # The engine at the exact commit, from the public repository.
        f"git clone --quiet {shlex.quote(plan.engine_url)} {REPO}",
        f"cd {REPO}",
        f"git checkout --quiet --detach {plan.engine_sha}",
        f'test "$(git rev-parse HEAD)" = {plan.engine_sha}',
        "uv sync --frozen",
        # The data volume holds the database and nothing else. The bootstrap made it XFS with
        # reflink. It moves to the data directory that the connector of the system reports.
        f"data_dir=\"$(uv run --frozen python -c {shlex.quote(data_dir)} {system} | tail -n1)\"",
        '[[ "$data_dir" == /home/ubuntu/* && "$data_dir" == "$(realpath -m -- "$data_dir")" ]]',
        'mkdir -p "$data_dir"',
        'test -z "$(ls -A "$data_dir")"',
        f'data_dev="$(findmnt -n -o SOURCE {BOOT_MOUNT})"',
        'test "$(lsblk -dn -o TYPE "$data_dev")" = disk',
        f'test "$(lsblk -bdn -o SIZE "$data_dev")" -eq $(({phase.data_gb} * 1024 ** 3))',
        f"sudo -n umount {BOOT_MOUNT}",
        'sudo -n mount -o noatime "$data_dev" "$data_dir"',
        'test "$(findmnt -n -o TARGET --target "$data_dir")" = "$data_dir"',
        'test "$(findmnt -n -o SOURCE --target "$data_dir")" = "$data_dev"',
        'xfs_info "$data_dir" | grep -q reflink=1',
        'test "$(stat -c %U "$data_dir")" = ubuntu',
        # PGSQL_DATA_DIR makes the file_copy adapter measure storage as the usage of the data volume.
        "set +e",
        f'PGSQL_DATA_DIR="$data_dir" timeout --signal=TERM --kill-after=10m {phase.deadline_min}m '
        f"{shlex.join(measure_command(plan, system))}",
        "status=$?",
        'exit "$status"',
    ])


def detach_command() -> str:
    """Remote shell snippet that installs REMOTE_SCRIPT from stdin and launches it detached."""
    return "\n".join([
        "set -euo pipefail",
        f"rm -f {REMOTE_EXIT} {REMOTE_EXIT}.part {REMOTE_PID} {REMOTE_PID}.part",
        f"cat > {REMOTE_SCRIPT}",
        f"chmod 700 {REMOTE_SCRIPT}",
        f"nohup setsid bash {REMOTE_SCRIPT} </dev/null >{REMOTE_LOG} 2>&1 &",
        "for _ in 1 2 3 4 5 6 7 8 9 10; do",
        f"  if [ -f {REMOTE_EXIT} ]; then exit 0; fi",
        f'  if [ -f {REMOTE_PID} ] && kill -0 "$(tr -d "[:space:]" < {REMOTE_PID})" 2>/dev/null; then exit 0; fi',
        "  sleep 0.5",
        "done",
        f"test -f {REMOTE_EXIT}",
    ])


def probe_command(*, milestones: bool = False) -> str:
    """Short remote status probe. Checks PID liveness BEFORE reading worker.exit to avoid exit race."""
    return "\n".join([
        'alive="no"',
        f'if [ -f {REMOTE_PID} ] && kill -0 "$(tr -d "[:space:]" < {REMOTE_PID})" 2>/dev/null; then alive="yes"; fi',
        'exit_code=""',
        f'if [ -f {REMOTE_EXIT} ]; then exit_code="$(tr -d "[:space:]" < {REMOTE_EXIT})"; fi',
        f'count="$(find {BOARD} -type f -name "*.json" 2>/dev/null | wc -l | tr -d "[:space:]")"',
        'printf "EXIT=%s\\nALIVE=%s\\nFILES=%s\\n---LOG---\\n" "$exit_code" "$alive" "$count"',
        (f"if [ -f {REMOTE_LOG} ]; then "
         f"grep -E '^=== \\[|^(verbs|dataops) bb_|^[a-z_]+: (attempt bb_|child )' {REMOTE_LOG} || test \"$?\" -eq 1; fi"
         if milestones else f"if [ -f {REMOTE_LOG} ]; then tail -n 5 {REMOTE_LOG}; fi"),
    ])


def describe(plan: Plan, batch: str) -> dict:
    """The batch as the operator reads it, before a launch and in a dry run."""
    phase = PHASES[plan.phase]
    first = next(iter(plan.systems))
    return {
        "phase": plan.phase,
        "batch": batch,
        "mode": "detached",
        "engine": {"repository": plan.engine_url, "ref": ENGINE_REF, "sha": plan.engine_sha},
        "hardware": {"instance_type": phase.instance_type, "vcpus": phase.vcpus, "root_gb": ROOT_GB,
                     "data_gb": phase.data_gb, "volume_type": "gp3", "region": REGION, "machine": plan.machine},
        "deadline_min": {"measure": phase.deadline_min, "vm_shutdown": phase.deadline_min + SHUTDOWN_MARGIN_MIN},
        "aws": {"account_id": plan.identity.account_id, "daplab_project": plan.identity.project,
                "owner": plan.identity.owner, "ssh_cidr": plan.ssh_cidr},
        "records": f"s3://{plan.bucket}/runs/manual/{batch}/<system>/<system>/{{macro,verbs,dataops}}/<YYYYMMDD>/<record>.json",
        "marker": f"s3://{plan.bucket}/completed/manual/{batch}/<system>.json",
        "workers": [{"system": system, "stack": stack_name(plan.phase, batch, system),
                     "measure": shlex.join(measure_command(plan, system))} for system in plan.systems],
        "worker_script": {first: worker_script(plan, first).splitlines()},
    }


# --- local process management -----------------------------------------------


class Sessions:
    """Short-lived ssh and rsync processes. An interrupt stops only active local transfers."""

    def __init__(self, spawn: Spawn = subprocess.Popen) -> None:
        self._spawn = spawn
        self._lock = threading.Lock()
        self._running: set[subprocess.Popen] = set()
        self._stopped = False

    def run(self, command: list[str], log, *, stdin=subprocess.DEVNULL, timeout: float | None = None) -> int:
        with self._lock:
            if self._stopped:
                raise SubmitError("interrupted")
            process = self._spawn(command, stdin=stdin, stdout=log, stderr=subprocess.STDOUT,
                                  start_new_session=True)
            self._running.add(process)
        try:
            if timeout is None:
                return process.wait()
            try:
                return process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    with suppress(subprocess.TimeoutExpired):
                        process.wait(timeout=5)
                return 124
        finally:
            with self._lock:
                self._running.discard(process)

    def stop(self) -> None:
        with self._lock:
            self._stopped = True
            for process in self._running:
                process.terminate()


def ssh_options(key: Path, scratch: Path) -> list[str]:
    return [*aws_runner.worker_ssh_options(str(key)), "-o", f"UserKnownHostsFile={scratch / 'known_hosts'}"]


# --- launch (detached) ------------------------------------------------------


def launch_remote(plan: Plan, system: str, address: str, key: Path, scratch: Path, sessions: Sessions) -> None:
    """Wait for worker bootstrap, upload REMOTE_SCRIPT, and start it detached on EC2."""
    options = ssh_options(key, scratch)
    target = f"ubuntu@{address}"
    script_file = scratch / "run-benchmark.sh"
    script_file.write_text(worker_script(plan, system) + "\n", encoding="utf-8")
    with (scratch / "launch.log").open("ab") as log:
        deadline = time.monotonic() + BOOT_TIMEOUT_SEC
        while sessions.run(["ssh", *options, target, f"test -f {READY_FILE}"], log, timeout=PROBE_TIMEOUT_SEC) != 0:
            if time.monotonic() > deadline:
                raise SubmitError(f"the worker did not finish its bootstrap in {BOOT_TIMEOUT_SEC // 60} minutes")
            time.sleep(BOOT_POLL_SEC)
        say(system, f"starting detached benchmark on {address}")
        with script_file.open("rb") as script_in:
            status = sessions.run(["ssh", *options, target, f"bash -c {shlex.quote(detach_command())}"],
                                  log, stdin=script_in, timeout=PROBE_TIMEOUT_SEC)
    if status != 0:
        raise SubmitError(f"could not start detached benchmark on {address} (exit code {status})")


def start_system(plan: Plan, batch: str, system: str, ami: str, aws: AwsCli, sessions: Sessions,
                 runs_dir: Path) -> dict[str, Any]:
    """Provision one worker and start its detached benchmark. Tears down only if launch fails."""
    phase = PHASES[plan.phase]
    stack = stack_name(plan.phase, batch, system)
    scratch = runs_dir / "submit" / batch / system
    instance_id = public_ip = error = ""
    try:
        scratch.mkdir(parents=True, exist_ok=True)
        say(system, f"launching {phase.instance_type} as stack {stack}")
        state = aws_runner.up(
            aws=aws, identity=plan.identity, stack=stack, phase=plan.phase, instance_type=phase.instance_type,
            ami_id=ami, ssh_cidr=plan.ssh_cidr, root_gb=ROOT_GB, data_gb=phase.data_gb, no_bucket=True,
            machine=plan.machine, runs_dir=runs_dir)
        worker = aws_runner.running_owned_instance(aws, stack, state, plan.identity, phase=plan.phase)
        instance_id = str(worker["instance_id"])
        public_ip = str(worker["public_ip"])
        launch_remote(plan, system, public_ip, aws_runner.key_file_path(runs_dir, stack), scratch, sessions)
    except EXPECTED_ERRORS as problem:
        error = str(problem)
        removed = remove_worker(plan, stack, aws, runs_dir)
        say(system, f"LAUNCH FAILED: {error}. Log: {scratch}")
        return {"stack": stack, "instance_id": instance_id, "public_ip": public_ip,
                "state": "failed", "error": error, "marker": "", "removed": removed}
    say(system, f"running detached on {instance_id} ({public_ip})")
    return {"stack": stack, "instance_id": instance_id, "public_ip": public_ip,
            "state": "running", "error": "", "marker": "", "removed": False}


def start(plan: Plan, aws: AwsCli, *, profile: str = DEFAULT_PROFILE, runs_dir: Path = aws_runner.RUNS,
          spawn: Spawn = subprocess.Popen) -> tuple[int, str]:
    """Launch all workers in parallel, save the batch manifest, and exit without waiting."""
    identity = plan.identity
    aws_runner.require_caller_owner(aws, identity)
    # The results bucket exists already. This command never creates or configures a bucket.
    aws.call_text(["s3api", "head-bucket", "--bucket", plan.bucket, "--expected-bucket-owner", identity.account_id])
    ami = aws_runner.resolve_ubuntu_ami(aws)
    batch = uuid.uuid4().hex
    print(json.dumps({**describe(plan, batch), "ami": ami}, indent=2), flush=True)

    manifest: dict[str, Any] = {
        "version": MANIFEST_VERSION,
        "batch": batch,
        "phase": plan.phase,
        "engine_url": plan.engine_url,
        "engine_sha": plan.engine_sha,
        "machine": plan.machine,
        "bucket": plan.bucket,
        "profile": profile,
        "identity": {"project": identity.project, "owner": identity.owner, "account_id": identity.account_id},
        "ssh_cidr": plan.ssh_cidr,
        "ami": ami,
        "started_at": dt.datetime.now(dt.UTC).isoformat(timespec="seconds"),
        "workload": list(plan.effective_workload),
        "systems": plan.systems,
        "workers": {
            system: {"stack": stack_name(plan.phase, batch, system), "instance_id": "", "public_ip": "",
                     "state": "launching", "error": "", "marker": "", "removed": False}
            for system in plan.systems
        },
    }

    sessions = Sessions(spawn)
    lock = threading.Lock()
    interrupted = False

    def launch_and_record(system: str) -> None:
        entry = start_system(plan, batch, system, ami, aws, sessions, runs_dir)
        with lock:
            manifest["workers"][system] = dict(entry)
            save_manifest(manifest, runs_dir)

    with batch_lock(runs_dir, batch):
        save_manifest(manifest, runs_dir)
        with runtime.catch_sigterm(), ThreadPoolExecutor(max_workers=len(plan.systems)) as pool:
            futures = [pool.submit(launch_and_record, system) for system in plan.systems]
            try:
                wait(futures)
            except KeyboardInterrupt:
                interrupted = True
                say("submit", "interrupted during launch: stopping pending SSH calls; already-detached workers keep running")
                sessions.stop()
                wait(futures)
        for future in futures:
            future.result()

    running = [s for s, w in manifest["workers"].items() if w["state"] == "running"]
    failed = [s for s, w in manifest["workers"].items() if w["state"] != "running"]
    for worker in manifest["workers"].values():
        if worker["state"] == "failed" and not worker["removed"]:
            say("submit", collapse_hint(plan, profile, worker["stack"]))
    say("submit", f"batch {batch}: {len(running)} of {len(plan.systems)} worker(s) running detached"
        + (f"; failed to start {', '.join(failed)}" if failed else ""))
    if running:
        deadline = shutdown_deadline_utc(manifest)
        say("submit", f"check status: uv run --frozen python -m leaderboard.submit status {batch}")
        say("submit", f"collect before VM shutdown (~{deadline}, from {plan.ssh_cidr}): "
            f"caffeinate -i uv run --frozen python -m leaderboard.submit collect {batch} --wait")
    if interrupted:
        return 130, batch
    return (1 if failed else 0), batch


# --- probe & status ---------------------------------------------------------


def describe_instance(aws: AwsCli, instance_id: str, fallback_ip: str) -> tuple[str, str]:
    """Return (ec2_state, public_ip) for one instance id."""
    if not instance_id:
        return "unknown", fallback_ip
    try:
        resp = aws.call_json(["ec2", "describe-instances", "--instance-ids", instance_id])
    except AwsError as problem:
        if "InvalidInstanceID.NotFound" in str(problem):
            return "terminated", ""
        raise
    for reservation in resp.get("Reservations") or []:
        for instance in reservation.get("Instances") or []:
            state = str((instance.get("State") or {}).get("Name") or "unknown")
            ip = str(instance.get("PublicIpAddress") or fallback_ip)
            return state, ip
    return "unknown", fallback_ip


def parse_probe_output(text: str) -> tuple[int | None, bool, int, str] | None:
    """Parse EXIT/ALIVE/FILES/---LOG--- output from probe_command()."""
    if "---LOG---\n" not in text:
        return None
    header, log_tail = text.split("---LOG---\n", 1)
    fields: dict[str, str] = {}
    for line in header.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            fields[k.strip()] = v.strip()
    if not {"EXIT", "ALIVE", "FILES"}.issubset(fields):
        return None
    raw_exit = fields["EXIT"]
    if raw_exit == "":
        exit_code = None
    else:
        try:
            exit_code = int(raw_exit)
        except ValueError:
            return None
    try:
        files = int(fields["FILES"] or "0")
    except ValueError:
        return None
    return exit_code, fields["ALIVE"] == "yes", files, log_tail.strip()


def probe_worker(worker: dict[str, Any], batch: str, system: str, aws: AwsCli,
                 runs_dir: Path, sessions: Sessions) -> Probe:
    """Check EC2 state and, if running, run a short SSH probe on one detached worker."""
    fallback_ip = str(worker.get("public_ip") or "")
    try:
        ec2_state, ip = describe_instance(aws, str(worker.get("instance_id") or ""), fallback_ip)
    except AwsError as problem:
        return Probe(ec2_state="unknown", public_ip=fallback_ip, finished=False, exit_code=None,
                     alive=False, files=0, log_tail="", probe_error=str(problem))
    if ec2_state in TERMINAL_EC2_STATES:
        return Probe(ec2_state=ec2_state, public_ip=ip, finished=True, exit_code=None,
                     alive=False, files=0, log_tail="", probe_error="")
    if ec2_state != "running":
        return Probe(ec2_state=ec2_state, public_ip=ip, finished=False, exit_code=None,
                     alive=False, files=0, log_tail="", probe_error=f"EC2 instance state is {ec2_state!r}")
    key = aws_runner.key_file_path(runs_dir, str(worker["stack"]))
    if not key.is_file():
        return Probe(ec2_state=ec2_state, public_ip=ip, finished=False, exit_code=None,
                     alive=False, files=0, log_tail="", probe_error=f"missing SSH key {key}")
    scratch = runs_dir / "submit" / batch / system
    scratch.mkdir(parents=True, exist_ok=True)
    options = ssh_options(key, scratch)
    with tempfile.TemporaryFile() as out:
        rc = sessions.run(["ssh", *options, f"ubuntu@{ip}", f"bash -c {shlex.quote(probe_command())}"],
                          out, timeout=PROBE_TIMEOUT_SEC)
        out.seek(0)
        text = out.read().decode("utf-8", errors="replace")
    if rc != 0:
        detail = (text.strip().splitlines() or [f"ssh exit {rc}"])[-1]
        return Probe(ec2_state=ec2_state, public_ip=ip, finished=False, exit_code=None,
                     alive=False, files=0, log_tail="", probe_error=detail)
    parsed = parse_probe_output(text)
    if parsed is None:
        return Probe(ec2_state=ec2_state, public_ip=ip, finished=False, exit_code=None,
                     alive=False, files=0, log_tail="", probe_error="unreadable probe output")
    exit_code, alive, files, log_tail = parsed
    finished = exit_code is not None or not alive
    return Probe(ec2_state=ec2_state, public_ip=ip, finished=finished, exit_code=exit_code,
                 alive=alive, files=files, log_tail=log_tail, probe_error="")


def status(batch_or_manifest: str | dict[str, Any], aws: AwsCli, *, runs_dir: Path = aws_runner.RUNS,
           spawn: Spawn = subprocess.Popen) -> dict[str, Any]:
    """Inspect every worker of a saved batch without mutating AWS or S3."""
    manifest = load_manifest(runs_dir, batch_or_manifest) if isinstance(batch_or_manifest, str) else batch_or_manifest
    batch = str(manifest["batch"])
    sessions = Sessions(spawn)
    report_workers: dict[str, Any] = {}
    for system, worker in manifest["workers"].items():
        if worker["state"] == "running":
            probe = probe_worker(worker, batch, system, aws, runs_dir, sessions)
            report_workers[system] = {
                **worker,
                "public_ip": probe.public_ip or worker.get("public_ip", ""),
                "ec2_state": probe.ec2_state,
                "finished": probe.finished,
                "exit_code": probe.exit_code,
                "alive": probe.alive,
                "board_files": probe.files,
                "probe_error": probe.probe_error,
                "log_tail": probe.log_tail.splitlines(),
            }
        else:
            report_workers[system] = dict(worker)
    summary = {
        "batch": batch,
        "phase": manifest["phase"],
        "engine_sha": manifest["engine_sha"],
        "machine": manifest["machine"],
        "ssh_cidr": manifest.get("ssh_cidr", ""),
        "started_at": manifest.get("started_at", ""),
        "vm_shutdown_at": shutdown_deadline_utc(manifest),
        "workers": report_workers,
    }
    print(json.dumps(summary, indent=2), flush=True)
    return summary


# --- collect & publish ------------------------------------------------------


def record_names(board: Path, system: str) -> list[str]:
    """The relative names of the pulled records, under the rule of the workflow: every
    JSON file is a record of this system, and at least one exists."""
    names = sorted(path.relative_to(board).as_posix() for path in board.rglob("*.json") if path.is_file())
    record = re.compile(rf"{system}/(macro/\d{{8}}/(campaign|bb)|(verbs|dataops)/\d{{8}}/bb)_[0-9a-f]{{8}}\.json")
    unexpected = [name for name in names if not record.fullmatch(name)]
    if unexpected:
        raise SubmitError(f"the worker holds JSON file(s) that are not records of {system}: {unexpected}")
    if not names:
        raise SubmitError("measure.py ended with exit code 0 but the worker holds no record")
    for name in names:
        try:
            if not isinstance(json.loads((board / name).read_bytes()), dict):
                raise ValueError("not an object")
        except ValueError as problem:
            raise SubmitError(f"{name} is not a JSON object ({problem})") from None
    return names


def put_immutable(aws: AwsCli, bucket: str, account_id: str, key: str, body: Path) -> None:
    """Create an S3 object with If-None-Match; allow exact-byte retry of the same batch."""
    result = aws.call_text([
        "s3api", "put-object", "--bucket", bucket, "--key", key, "--body", str(body),
        "--content-type", "application/json", "--if-none-match", "*",
        "--expected-bucket-owner", account_id,
    ], check=False)
    if result.returncode == 0:
        return
    stderr = (result.stderr or "").strip()
    if "PreconditionFailed" in stderr:
        with tempfile.TemporaryDirectory(prefix="branchbench-verify-") as tmp:
            existing = Path(tmp) / "existing.json"
            fetched = aws.call_text([
                "s3api", "get-object", "--bucket", bucket, "--key", key,
                "--expected-bucket-owner", account_id, str(existing),
            ], check=False)
            if fetched.returncode == 0 and existing.is_file() and existing.read_bytes() == body.read_bytes():
                return
        raise AwsError(f"PreconditionFailed: s3://{bucket}/{key} already exists with different content")
    raise AwsError(f"aws s3api put-object failed (exit {result.returncode}): {stderr or result.stdout.strip()}")


def publish(plan: Plan, batch: str, system: str, board: Path, aws: AwsCli) -> str:
    """Create the record objects, then the marker. Return the key of the marker."""
    files = record_names(board, system)
    for name in files:
        put_immutable(aws, plan.bucket, plan.identity.account_id, f"runs/manual/{batch}/{system}/{name}", board / name)
    marker = board.parent / "marker.json"
    marker.write_text(json.dumps({"phase": plan.phase, "system": system, "meta": plan.systems[system],
                                  "engine_sha": plan.engine_sha, "files": files}, indent=1), encoding="utf-8")
    key = f"completed/manual/{batch}/{system}.json"
    put_immutable(aws, plan.bucket, plan.identity.account_id, key, marker)
    return key


def remove_worker(plan: Plan, stack: str, aws: AwsCli, runs_dir: Path) -> bool:
    """Remove every AWS resource of one worker. True when none is left."""
    try:
        summary = aws_runner.collapse(aws=aws, identity=plan.identity, stack=stack, phase=plan.phase,
                                      keep_bucket=True, keep_local_site=True, runs_dir=runs_dir)
    except EXPECTED_ERRORS as problem:
        say(stack, f"the removal failed: {problem}")
        return False
    return bool(summary["collapsed"])


def collapse_hint(plan: Plan, profile: str, stack: str) -> str:
    return (
        "resources of this worker are left. Remove them with: ./leaderboard/aws_runner.sh collapse "
        f"--keep-bucket --keep-local-site --phase {shlex.quote(plan.phase)} --profile {shlex.quote(profile)} "
        f"--daplab-project {shlex.quote(plan.identity.project)} --owner {shlex.quote(plan.identity.owner)} "
        f"--daplab-account-id {plan.identity.account_id} --stack {stack}"
    )


def pull_worker_artifacts(system: str, address: str, key: Path, scratch: Path,
                          sessions: Sessions, *, failed: bool) -> tuple[int, int]:
    """Pull /home/ubuntu/board records and worker logs. Return (board_rc, log_rc)."""
    options = ssh_options(key, scratch)
    target = f"ubuntu@{address}"
    board = scratch / "board"
    board.mkdir(parents=True, exist_ok=True)
    with (scratch / "collect.log").open("ab") as log:
        # Without -l and -D, rsync copies regular files only.
        board_rc = sessions.run(
            ["rsync", "-rz", f"--include=/{system}/", f"--include=/{system}/macro/***",
             f"--include=/{system}/verbs/***", f"--include=/{system}/dataops/***",
             "--exclude=*", "-e", f"ssh {shlex.join(options)}", f"{target}:{BOARD}/", f"{board}/"], log)
        # Keep logs strictly outside board/ so they never enter record_names() or S3.
        log_rc = sessions.run(["rsync", "-z", "-e", f"ssh {shlex.join(options)}",
                               f"{target}:{REMOTE_LOG}", str(scratch / "worker.log")], log, timeout=PROBE_TIMEOUT_SEC)
        if failed:
            with (scratch / "cloud-init.tail.log").open("wb") as ci_log, suppress(SubmitError):
                sessions.run(["ssh", *options, target, "tail -n 200 /var/log/cloud-init-output.log 2>/dev/null || true"],
                             ci_log, timeout=PROBE_TIMEOUT_SEC)
    return board_rc, log_rc


def collect_system(plan: Plan, manifest: dict[str, Any], system: str, aws: AwsCli,
                   runs_dir: Path, sessions: Sessions, lock: threading.Lock, profile: str) -> bool:
    """Collect one worker if finished. Return True if this worker is now finalized (not running)."""
    batch = str(manifest["batch"])
    with lock:
        worker = dict(manifest["workers"][system])
    stack = str(worker["stack"])
    scratch = runs_dir / "submit" / batch / system
    board = scratch / "board"

    def save(updated: dict[str, Any]) -> None:
        with lock:
            manifest["workers"][system] = dict(updated)
            save_manifest(manifest, runs_dir)

    def cleanup_if_needed(updated: dict[str, Any]) -> None:
        if not updated.get("removed"):
            updated["removed"] = remove_worker(plan, stack, aws, runs_dir)
            save(updated)
        if updated["state"] == "published" and updated.get("removed"):
            shutil.rmtree(scratch, ignore_errors=True)

    # Never remove a worker whose `start` has not finished recording its instance ID.
    if worker["state"] == "launching":
        say(system, f"still in state 'launching'; wait for start or clean up manually. {collapse_hint(plan, profile, stack)}")
        return False

    # Retry cleanup only if already terminal.
    if worker["state"] in ("published", "failed"):
        cleanup_if_needed(worker)
        return True

    # Retry S3 publication directly from locally pulled board records.
    if worker["state"] == "pulled":
        try:
            marker = publish(plan, batch, system, board, aws)
        except EXPECTED_ERRORS as problem:
            worker["error"] = str(problem)
            save(worker)
            say(system, f"UPLOAD FAILED, records kept locally at {board}: {problem}")
        else:
            worker["state"] = "published"
            worker["marker"] = marker
            worker["error"] = ""
            save(worker)
            say(system, f"published s3://{plan.bucket}/{marker}")
        cleanup_if_needed(worker)
        return True

    # Worker is running: probe without disturbing it.
    probe = probe_worker(worker, batch, system, aws, runs_dir, sessions)
    if probe.public_ip:
        worker["public_ip"] = probe.public_ip
    if not probe.finished:
        if probe.probe_error:
            say(system, f"EC2 {probe.ec2_state} ({probe.public_ip or 'no ip'}), probe failed "
                f"(ssh_cidr={plan.ssh_cidr}): {probe.probe_error}")
        else:
            say(system, f"still running on {probe.public_ip} ({probe.files} board file(s))")
        return False

    # Worker finished on EC2: pull, validate, publish if exit 0, then remove worker.
    scratch.mkdir(parents=True, exist_ok=True)
    error = ""
    if probe.ec2_state != "running":
        error = f"worker EC2 instance ended in state {probe.ec2_state!r} before collection"
    else:
        key = aws_runner.key_file_path(runs_dir, stack)
        failed_run = probe.exit_code != 0
        try:
            board_rc, log_rc = pull_worker_artifacts(system, probe.public_ip, key, scratch, sessions, failed=failed_run)
        except EXPECTED_ERRORS as problem:
            say(system, f"PULL FAILED (worker kept alive for retry): {problem}")
            return False
        if failed_run and log_rc != 0:
            say(system, f"worker.log pull failed (exit code {log_rc}); worker kept alive so diagnostics can be retried")
            return False
        if probe.exit_code is None:
            error = "worker benchmark process ended without writing worker.exit"
        elif probe.exit_code != 0:
            error = f"the worker script ended with exit code {probe.exit_code}, so the measurement is not complete"
        elif board_rc != 0:
            say(system, f"rsync failed (exit code {board_rc}); worker kept alive so collect can retry")
            return False
        else:
            try:
                record_names(board, system)
            except EXPECTED_ERRORS as problem:
                error = str(problem)

    if error:
        worker["state"] = "failed"
        worker["error"] = error
        save(worker)
        cleanup_if_needed(worker)
        say(system, f"FAILED, no marker: {error}. Log and pulled records: {scratch}")
        return True

    # Local records are complete and valid: persist `pulled` before publishing so upload retries need no VM.
    worker["state"] = "pulled"
    worker["error"] = ""
    save(worker)
    try:
        marker = publish(plan, batch, system, board, aws)
    except EXPECTED_ERRORS as problem:
        worker["error"] = str(problem)
        save(worker)
        cleanup_if_needed(worker)
        say(system, f"UPLOAD FAILED, no marker: {problem}. Re-run collect to retry from {board}")
        return True

    worker["state"] = "published"
    worker["marker"] = marker
    worker["error"] = ""
    save(worker)
    cleanup_if_needed(worker)
    say(system, f"published s3://{plan.bucket}/{marker}")
    return True


def collect(batch_or_manifest: str | dict[str, Any], aws: AwsCli, *, wait_all: bool = False,
            poll_sec: int = DEFAULT_POLL_SEC, profile: str = "", runs_dir: Path = aws_runner.RUNS,
            spawn: Spawn = subprocess.Popen, sleeper: Callable[[float], None] = time.sleep) -> int:
    """Collect finished workers of one batch, publish their results, and remove their VMs."""
    manifest = load_manifest(runs_dir, batch_or_manifest) if isinstance(batch_or_manifest, str) else batch_or_manifest
    batch = str(manifest["batch"])
    plan = plan_from_manifest(manifest)
    effective_profile = profile or str(manifest.get("profile") or DEFAULT_PROFILE)
    aws_runner.require_caller_owner(aws, plan.identity)

    sessions = Sessions(spawn)
    lock = threading.Lock()
    interrupted = False
    with batch_lock(runs_dir, batch):
        try:
            with runtime.catch_sigterm():
                while True:
                    systems = list(manifest["workers"])
                    with ThreadPoolExecutor(max_workers=max(1, len(systems))) as pool:
                        futures = [pool.submit(collect_system, plan, manifest, system, aws, runs_dir,
                                               sessions, lock, effective_profile)
                                   for system in systems]
                        wait(futures)
                    results = [future.result() for future in futures]
                    if all(results) or not wait_all:
                        break
                    sleeper(poll_sec)
        except KeyboardInterrupt:
            interrupted = True
            say("submit", "stopped waiting locally; still-running EC2 workers were not touched")
            sessions.stop()

    workers = manifest["workers"]
    with suppress(OSError):
        (runs_dir / "submit" / batch).rmdir()

    for worker in workers.values():
        if worker["state"] not in ("running", "launching") and not worker.get("removed"):
            say("submit", collapse_hint(plan, effective_profile, str(worker["stack"])))
    published = [s for s, w in workers.items() if w["state"] == "published"]
    active = [s for s, w in workers.items() if w["state"] in ("running", "launching")]
    failed = [s for s, w in workers.items() if w["state"] in ("failed", "pulled")]
    unremoved = [s for s, w in workers.items() if w["state"] not in ("running", "launching") and not w.get("removed")]
    parts = [f"{len(published)} of {len(workers)} published"]
    if active:
        parts.append(f"still running: {', '.join(active)}")
    if failed:
        parts.append(f"no marker for {', '.join(failed)}")
    say("submit", f"batch {batch}: " + "; ".join(parts))
    if interrupted:
        return 130
    return 1 if failed or unremoved else 0


# --- credentials ------------------------------------------------------------


def aws_cli(profile: str, lifetime_min: int, runner: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> AwsCli:
    """The AWS CLI with the keys of one profile, resolved one time.

    A profile can start a credential process on every call, which takes seconds. The
    keys go into the environment of the `aws` child processes and nowhere else: not to
    ssh, rsync or git, not to a worker, and not to a file, an argument or a log. An
    `aws` child has its own session, so Ctrl-C does not cut a launch in two.
    """
    exported = runner(["aws", "configure", "export-credentials", "--profile", profile, "--format", "process"],
                      capture_output=True, text=True)
    if exported.returncode != 0:
        detail = (exported.stderr or "").strip() or f"exit {exported.returncode}"
        raise SubmitError(f"cannot read the credentials of AWS profile {profile!r}: {detail}")
    try:
        keys = json.loads(exported.stdout)
        secrets = {"AWS_ACCESS_KEY_ID": keys["AccessKeyId"], "AWS_SECRET_ACCESS_KEY": keys["SecretAccessKey"]}
        if keys.get("SessionToken"):
            secrets["AWS_SESSION_TOKEN"] = keys["SessionToken"]
        expires = dt.datetime.fromisoformat(keys["Expiration"]) if keys.get("Expiration") else None
        too_early = expires is not None and expires < dt.datetime.now(dt.UTC) + dt.timedelta(minutes=lifetime_min)
    except (ValueError, KeyError, TypeError):
        raise SubmitError(f"AWS profile {profile!r} returned no usable credentials") from None
    if too_early:
        raise SubmitError(f"the credentials of AWS profile {profile!r} expire at {expires.isoformat()}, "
                          f"before a batch of {lifetime_min} minutes can end")
    replaced = ("AWS_PROFILE", "AWS_DEFAULT_PROFILE", "AWS_SESSION_TOKEN")
    environment = {name: value for name, value in os.environ.items() if name not in replaced} | secrets
    return AwsCli(region=REGION, runner=functools.partial(runner, env=environment, start_new_session=True))


# --- command line -----------------------------------------------------------


def system_keys(text: str) -> list[str]:
    keys = list(dict.fromkeys(text.replace(",", " ").split()))
    if not keys or not all(SYSTEM_KEY_RE.fullmatch(key) for key in keys):
        raise argparse.ArgumentTypeError(f"{text!r} must name system keys such as {','.join(REFERENCE_SYSTEMS[:2])}")
    return keys


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m leaderboard.submit",
        description="Launch detached EC2 benchmark workers and collect their results from this Mac.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_start = sub.add_parser("start", help="launch detached EC2 workers and save a batch manifest")
    p_start.add_argument("phase", choices=sorted(PHASES),
                         help="alpha: Microbench smoke run on t3a.xlarge. prod: the full run on c8i.4xlarge.")
    p_start.add_argument("--lane", choices=LANES, default="",
                         help="override the phase default lane (all, micro, macro, or dataops)")
    p_start.add_argument("--dry-run", action="store_true",
                         help="print the plan; call no AWS API, launch nothing and upload nothing")
    p_start.add_argument("--systems", type=system_keys, default=list(REFERENCE_SYSTEMS),
                         help=f"comma-separated self-hosted system keys (default: {','.join(REFERENCE_SYSTEMS)})")
    p_start.add_argument("--profile", default=DEFAULT_PROFILE, help=f"AWS CLI profile (default: {DEFAULT_PROFILE})")
    p_start.add_argument("--daplab-project", default=DEFAULT_PROJECT, help=f"DAPLab project tag (default: {DEFAULT_PROJECT})")
    p_start.add_argument("--owner", default=DEFAULT_OWNER, help=f"IAM user and billing-tag1 (default: {DEFAULT_OWNER})")
    p_start.add_argument("--daplab-account-id", default=DEFAULT_ACCOUNT, help=f"AWS account (default: {DEFAULT_ACCOUNT})")
    p_start.add_argument("--bucket", default="",
                         help=f"existing results bucket (default: <project>-<owner>-branchbench-results-<account>-{REGION})")
    p_start.add_argument("--ssh-cidr", default="",
                         help="the one IPv4 address, as /32, that may reach the workers over SSH (default: this Mac's public address)")

    p_status = sub.add_parser("status", help="check the status of detached workers in a saved batch")
    p_status.add_argument("batch", help="batch UUID or unique hex prefix")
    p_status.add_argument("--profile", default="", help="override AWS CLI profile stored in the batch manifest")

    p_collect = sub.add_parser("collect", help="collect finished workers, upload to S3, and remove finished VMs")
    p_collect.add_argument("batch", help="batch UUID or unique hex prefix")
    p_collect.add_argument("--wait", action="store_true", help="keep polling until every worker finishes")
    p_collect.add_argument("--poll-sec", type=int, default=DEFAULT_POLL_SEC,
                           help=f"seconds between polls when --wait is set (default: {DEFAULT_POLL_SEC})")
    p_collect.add_argument("--profile", default="", help="override AWS CLI profile stored in the batch manifest")
    return parser


def make_plan(args: argparse.Namespace, engine_url: str, scratch: Path) -> Plan:
    identity = DaplabIdentity(args.daplab_project, args.owner, args.daplab_account_id)
    bucket = args.bucket or f"{identity.name_prefix}-branchbench-results-{identity.account_id}-{REGION}"
    if not aws_runner.BUCKET_RE.fullmatch(bucket):
        raise SubmitError(f"invalid --bucket {bucket!r}")
    for system in args.systems:
        aws_runner.validate_stack(stack_name(args.phase, "0" * 32, system))
    ssh_cidr = aws_runner.detect_caller_cidr(args.ssh_cidr)
    if not ssh_cidr.endswith("/32"):
        raise SubmitError(f"--ssh-cidr must be one IPv4 address as /32, got {ssh_cidr}")
    lane = getattr(args, "lane", "")
    workload = ("--phase", args.phase, "--lane", lane) if lane else PHASES[args.phase].workload
    sha, meta = read_engine(engine_url, args.phase, args.systems, scratch / "engine.git", workload)
    return Plan(args.phase, engine_url, sha, meta, identity, bucket, ssh_cidr, workload)


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        missing = [tool for tool in ("aws", "git", "rsync", "ssh") if shutil.which(tool) is None]
        if missing:
            raise SubmitError(f"not on PATH: {', '.join(missing)}")
        if args.command == "start":
            with tempfile.TemporaryDirectory(prefix="branchbench-submit-") as scratch:
                plan = make_plan(args, ENGINE_URL, Path(scratch))
            if args.dry_run:
                print(json.dumps({"dry_run": True, **describe(plan, "<batch>")}, indent=2))
                return 0
            aws = aws_cli(args.profile, LAUNCH_LIFETIME_MIN)
            code, _ = start(plan, aws, profile=args.profile)
            return code
        manifest = load_manifest(aws_runner.RUNS, args.batch)
        profile = args.profile or str(manifest.get("profile") or DEFAULT_PROFILE)
        if args.command == "status":
            aws = aws_cli(profile, STATUS_LIFETIME_MIN)
            status(manifest, aws)
            return 0
        lifetime = (PHASES[manifest["phase"]].deadline_min + SHUTDOWN_MARGIN_MIN) if args.wait else LAUNCH_LIFETIME_MIN
        aws = aws_cli(profile, lifetime)
        return collect(manifest, aws, wait_all=args.wait, poll_sec=args.poll_sec, profile=profile)
    except (SubmitError, AwsError) as problem:
        print(f"submit: {problem}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
