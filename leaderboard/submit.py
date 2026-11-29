"""Measure database systems on fresh EC2 workers and submit the records from this Mac.

From the repository root, on the controller Mac:
    uv run --frozen python -m leaderboard.submit alpha [--dry-run]
    uv run --frozen python -m leaderboard.submit prod [--dry-run]

An operator starts this command by hand. No workflow calls it, and it starts no workflow.

One batch measures every selected system at one commit: the head of `main` of the public
BranchBench2 repository when the command starts. Each system gets its own fresh worker,
and all workers run at the same time.

    alpha   t3a.xlarge, 4 vCPU, 64 GiB data disk     measure.py --phase alpha --lane micro --smoke
    prod    c8i.4xlarge, 16 vCPU, 500 GiB data disk   measure.py --phase prod --lane all

Database code runs only on a worker. A worker has no instance profile, so it holds no AWS
credential. This Mac reads the measured commit as Git objects. It never checks that commit
out, imports it or runs it.

The Mac pulls the records over SSH and uploads them with its AWS profile. Every object is
created with If-None-Match, so no upload replaces an existing object:

    runs/manual/<batch>/<system>/<relative-file>     the records, first
    completed/manual/<batch>/<system>.json           the marker, last: {phase, system, meta, engine_sha, files}

<batch> is uuid.uuid4().hex. A system gets its marker only when measure.py ended with exit
code 0, every pulled JSON file is a record of that system, and every upload succeeded. A
system without a marker never reaches the site. It does not stop the other systems.

leaderboard.aws_runner creates and removes each worker with its own key pair and security
group. Their tags prove ownership before a removal. Every worker is removed when its system
ends, also after a failure or an interrupt. The exit code is 0 when every system is
published and every worker is removed, 1 when a system failed or a worker is left, 2 when
the request is refused before a launch, and 130 after an interrupt.
"""

from __future__ import annotations

import argparse
import datetime as dt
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
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path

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
# aws_runner.bootstrap_user_data mounts the data volume here and creates this file last.
BOOT_MOUNT = "/mnt/nvme"
READY_FILE = aws_runner.WORKER_READY_FILE
BOOT_TIMEOUT_SEC = 900
BOOT_POLL_SEC = 10
# A worker powers off this long after the deadline of measure.py, whatever else happens.
SHUTDOWN_MARGIN_MIN = 45
GIT_TIMEOUT_SEC = 120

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

    @property
    def machine(self) -> str:
        """The machine label of every record. The workflow uses the same label for this hardware."""
        return f"aws-{self.phase}-{PHASES[self.phase].instance_type}-{REGION}"


@dataclass(frozen=True)
class Result:
    system: str
    error: str  # empty when the system has its marker
    stack: str
    removed: bool  # no AWS resource of the stack is left


def say(who: str, message: str) -> None:
    sys.stdout.write(f"[{who}] {message}\n")
    sys.stdout.flush()


# --- plan -------------------------------------------------------------------


def git(*args: str) -> str:
    try:
        result = subprocess.run(["git", *args], capture_output=True, text=True, timeout=GIT_TIMEOUT_SEC)
    except subprocess.TimeoutExpired:
        raise SubmitError(f"git {args[0]} passed its {GIT_TIMEOUT_SEC} s deadline") from None
    if result.returncode != 0:
        raise SubmitError(f"git {' '.join(args)} failed: {result.stderr.strip() or f'exit {result.returncode}'}")
    return result.stdout


def read_engine(url: str, phase: str, systems: list[str], scratch: Path) -> tuple[str, dict[str, dict]]:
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
    flags = [argument for argument in PHASES[phase].workload if argument.startswith("--")]
    measure = git(*repository, "show", f"{sha}:{MEASURE_SCRIPT}")
    missing = [flag for flag in flags if flag not in measure]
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
    return ["uv", "run", "--frozen", "python", MEASURE_SCRIPT, "--system", system, *PHASES[plan.phase].workload,
            "--output", BOARD, "--machine", plan.machine]


def worker_script(plan: Plan, system: str) -> str:
    """What one worker runs. The last command is measure.py, so its exit code is the script's."""
    phase = PHASES[plan.phase]
    data_dir = ("import sys; from dblib.connector import load_connector; "
                'print(load_connector(sys.argv[1]).scope()["data_dir"])')
    return "\n".join([
        "set -euxo pipefail",
        'export PATH="$HOME/.local/bin:$PATH"',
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
        f'PGSQL_DATA_DIR="$data_dir" timeout --signal=TERM --kill-after=10m {phase.deadline_min}m '
        f"{shlex.join(measure_command(plan, system))}",
    ])


def describe(plan: Plan, batch: str) -> dict:
    """The batch as the operator reads it, before a launch and in a dry run."""
    phase = PHASES[plan.phase]
    first = next(iter(plan.systems))
    return {
        "phase": plan.phase,
        "batch": batch,
        "engine": {"repository": plan.engine_url, "ref": ENGINE_REF, "sha": plan.engine_sha},
        "hardware": {"instance_type": phase.instance_type, "vcpus": phase.vcpus, "root_gb": ROOT_GB,
                     "data_gb": phase.data_gb, "volume_type": "gp3", "region": REGION, "machine": plan.machine},
        "deadline_min": {"measure": phase.deadline_min, "vm_shutdown": phase.deadline_min + SHUTDOWN_MARGIN_MIN},
        "aws": {"account_id": plan.identity.account_id, "daplab_project": plan.identity.project,
                "owner": plan.identity.owner, "ssh_cidr": plan.ssh_cidr},
        "records": f"s3://{plan.bucket}/runs/manual/{batch}/<system>/<system>/{{macro,verbs}}/<YYYYMMDD>/<record>.json",
        "marker": f"s3://{plan.bucket}/completed/manual/{batch}/<system>.json",
        "workers": [{"system": system, "stack": stack_name(plan.phase, batch, system),
                     "measure": shlex.join(measure_command(plan, system))} for system in plan.systems],
        "worker_script": {first: worker_script(plan, first).splitlines()},
    }


# --- one worker -------------------------------------------------------------


class Sessions:
    """The ssh and rsync processes of a batch. An interrupt stops them all.

    Each process gets its own session, so Ctrl-C in the terminal reaches only this
    program. The program then stops the processes and removes the workers.
    """

    def __init__(self, spawn: Spawn = subprocess.Popen) -> None:
        self._spawn = spawn
        self._lock = threading.Lock()
        self._running: set[subprocess.Popen] = set()
        self._stopped = False

    def run(self, command: list[str], log) -> int:
        with self._lock:
            if self._stopped:
                raise SubmitError("interrupted")
            process = self._spawn(command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                  start_new_session=True)
            self._running.add(process)
        try:
            return process.wait()
        finally:
            with self._lock:
                self._running.discard(process)

    def stop(self) -> None:
        with self._lock:
            self._stopped = True
            for process in self._running:
                process.terminate()


def measure(plan: Plan, system: str, address: str, key: Path, scratch: Path, sessions: Sessions) -> Path:
    """Run the worker script over SSH and pull the records. Return the local directory that holds them."""
    options = [*aws_runner.worker_ssh_options(str(key)), "-o", f"UserKnownHostsFile={scratch / 'known_hosts'}"]
    target = f"ubuntu@{address}"
    board = scratch / "board"
    with (scratch / "worker.log").open("ab") as log:
        deadline = time.monotonic() + BOOT_TIMEOUT_SEC
        while sessions.run(["ssh", *options, target, f"test -f {READY_FILE}"], log) != 0:
            if time.monotonic() > deadline:
                raise SubmitError(f"the worker did not finish its bootstrap in {BOOT_TIMEOUT_SEC // 60} minutes")
            time.sleep(BOOT_POLL_SEC)
        say(system, f"measuring on {address}")
        status = sessions.run(["ssh", *options, target, f"bash -lc {shlex.quote(worker_script(plan, system))}"], log)
        # Without -l and -D, rsync copies regular files only. The pull also follows a failed
        # measurement, because the records then show how far it came.
        pulled = sessions.run(
            ["rsync", "-rz", f"--include=/{system}/", f"--include=/{system}/macro/***", f"--include=/{system}/verbs/***",
             "--exclude=*", "-e", f"ssh {shlex.join(options)}", f"{target}:{BOARD}/", f"{board}/"], log)
    if status != 0:
        raise SubmitError(f"the worker script ended with exit code {status}, so the measurement is not complete")
    if pulled != 0:
        raise SubmitError(f"rsync could not pull the records (exit code {pulled})")
    return board


def record_names(board: Path, system: str) -> list[str]:
    """The relative names of the pulled records, under the rule of the workflow: every
    JSON file is a record of this system, and at least one exists."""
    names = sorted(path.relative_to(board).as_posix() for path in board.rglob("*.json") if path.is_file())
    record = re.compile(rf"{system}/(macro/\d{{8}}/(campaign|bb)|verbs/\d{{8}}/bb)_[0-9a-f]{{8}}\.json")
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


def publish(plan: Plan, batch: str, system: str, board: Path, aws: AwsCli) -> str:
    """Create the record objects, then the marker. Return the key of the marker."""

    def create(key: str, body: Path) -> None:  # S3 refuses the request when the key exists
        aws.call_json(["s3api", "put-object", "--bucket", plan.bucket, "--key", key, "--body", str(body),
                       "--content-type", "application/json", "--if-none-match", "*",
                       "--expected-bucket-owner", plan.identity.account_id])

    files = record_names(board, system)
    for name in files:
        create(f"runs/manual/{batch}/{system}/{name}", board / name)
    marker = board.parent / "marker.json"
    marker.write_text(json.dumps({"phase": plan.phase, "system": system, "meta": plan.systems[system],
                                  "engine_sha": plan.engine_sha, "files": files}, indent=1), encoding="utf-8")
    key = f"completed/manual/{batch}/{system}.json"
    create(key, marker)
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


def submit_system(plan: Plan, batch: str, system: str, ami: str, aws: AwsCli, sessions: Sessions,
                  runs_dir: Path) -> Result:
    """Measure one system on its own worker, publish a complete measurement, and remove the worker."""
    phase = PHASES[plan.phase]
    stack = stack_name(plan.phase, batch, system)
    scratch = runs_dir / "submit" / batch / system
    error = marker = ""
    try:
        scratch.mkdir(parents=True)
        say(system, f"launching {phase.instance_type} as stack {stack}")
        state = aws_runner.up(
            aws=aws, identity=plan.identity, stack=stack, phase=plan.phase, instance_type=phase.instance_type,
            ami_id=ami, ssh_cidr=plan.ssh_cidr, root_gb=ROOT_GB, data_gb=phase.data_gb, no_bucket=True,
            machine=plan.machine, runs_dir=runs_dir)
        worker = aws_runner.running_owned_instance(aws, stack, state, plan.identity, phase=plan.phase)
        board = measure(plan, system, worker["public_ip"], aws_runner.key_file_path(runs_dir, stack), scratch, sessions)
        marker = publish(plan, batch, system, board, aws)
    except EXPECTED_ERRORS as problem:
        error = str(problem)
    finally:
        removed = remove_worker(plan, stack, aws, runs_dir)
    if error:
        say(system, f"FAILED, no marker: {error}. Log and pulled records: {scratch}")
    else:
        shutil.rmtree(scratch)
        say(system, f"published s3://{plan.bucket}/{marker}")
    return Result(system, error, stack, removed)


# --- batch ------------------------------------------------------------------


def run(plan: Plan, aws: AwsCli, *, profile: str = DEFAULT_PROFILE, runs_dir: Path = aws_runner.RUNS,
        spawn: Spawn = subprocess.Popen) -> int:
    """Measure every system of the plan at the same time and publish each complete measurement."""
    identity = plan.identity
    aws_runner.require_caller_owner(aws, identity)
    # The results bucket exists already. This command never creates or configures a bucket.
    aws.call_text(["s3api", "head-bucket", "--bucket", plan.bucket, "--expected-bucket-owner", identity.account_id])
    ami = aws_runner.resolve_ubuntu_ami(aws)
    batch = uuid.uuid4().hex
    print(json.dumps({**describe(plan, batch), "ami": ami}, indent=2), flush=True)

    sessions = Sessions(spawn)
    futures = []
    interrupted = False
    with runtime.catch_sigterm(), ThreadPoolExecutor(max_workers=len(plan.systems)) as pool:
        try:
            for system in plan.systems:
                futures.append(pool.submit(submit_system, plan, batch, system, ami, aws, sessions, runs_dir))
            wait(futures)
        except KeyboardInterrupt:
            interrupted = True
            say("submit", "interrupted: stopping the sessions and removing every worker")
            sessions.stop()
    results = [future.result() for future in futures]
    with suppress(OSError):  # the directory stays when a failed system left its log and records there
        (runs_dir / "submit" / batch).rmdir()

    for result in results:
        if not result.removed:
            say("submit", "resources of this worker are left. Remove them with: ./leaderboard/aws_runner.sh collapse "
                f"--keep-bucket --keep-local-site --phase {shlex.quote(plan.phase)} --profile {shlex.quote(profile)} "
                f"--daplab-project {shlex.quote(identity.project)} --owner {shlex.quote(identity.owner)} "
                f"--daplab-account-id {identity.account_id} --stack {result.stack}")
    failed = [result.system for result in results if result.error]
    say("submit", f"batch {batch}: {len(results) - len(failed)} of {len(results)} system(s) published"
        + (f"; no marker for {', '.join(failed)}" if failed else ""))
    if interrupted:
        return 130
    return 1 if failed or not all(result.removed for result in results) else 0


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
        description="Measure database systems on fresh EC2 workers and submit the records from this Mac.")
    parser.add_argument("phase", choices=sorted(PHASES),
                        help="alpha: Microbench smoke run on t3a.xlarge. prod: the full run on c8i.4xlarge.")
    parser.add_argument("--dry-run", action="store_true",
                        help="print the plan; call no AWS API, launch nothing and upload nothing")
    parser.add_argument("--systems", type=system_keys, default=list(REFERENCE_SYSTEMS),
                        help=f"comma-separated self-hosted system keys (default: {','.join(REFERENCE_SYSTEMS)})")
    parser.add_argument("--profile", default=DEFAULT_PROFILE, help=f"AWS CLI profile (default: {DEFAULT_PROFILE})")
    parser.add_argument("--daplab-project", default=DEFAULT_PROJECT, help=f"DAPLab project tag (default: {DEFAULT_PROJECT})")
    parser.add_argument("--owner", default=DEFAULT_OWNER, help=f"IAM user and billing-tag1 (default: {DEFAULT_OWNER})")
    parser.add_argument("--daplab-account-id", default=DEFAULT_ACCOUNT, help=f"AWS account (default: {DEFAULT_ACCOUNT})")
    parser.add_argument("--bucket", default="",
                        help=f"existing results bucket (default: <project>-<owner>-branchbench-results-<account>-{REGION})")
    parser.add_argument("--ssh-cidr", default="",
                        help="the one IPv4 address, as /32, that may reach the workers over SSH (default: this Mac's public address)")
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
    sha, meta = read_engine(engine_url, args.phase, args.systems, scratch / "engine.git")
    return Plan(args.phase, engine_url, sha, meta, identity, bucket, ssh_cidr)


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        missing = [tool for tool in ("aws", "git", "rsync", "ssh") if shutil.which(tool) is None]
        if missing:
            raise SubmitError(f"not on PATH: {', '.join(missing)}")
        with tempfile.TemporaryDirectory(prefix="branchbench-submit-") as scratch:
            plan = make_plan(args, ENGINE_URL, Path(scratch))
        if args.dry_run:
            print(json.dumps({"dry_run": True, **describe(plan, "<batch>")}, indent=2))
            return 0
        phase = PHASES[args.phase]
        aws = aws_cli(args.profile, phase.deadline_min + SHUTDOWN_MARGIN_MIN + BOOT_TIMEOUT_SEC // 60)
        return run(plan, aws, profile=args.profile)
    except (SubmitError, AwsError) as problem:
        print(f"submit: {problem}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
