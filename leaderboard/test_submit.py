"""Tests of the detached manual submission commands, leaderboard.submit.

They call no AWS API and start no VM. AWS is the in-memory cloud of the runner lifecycle
tests, with a results bucket that only creates objects. The engine is a local Git
repository. ssh and rsync are fake processes that act as detached workers would.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import re
import shlex
import shutil
import signal
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from leaderboard import aws_runner, import_results, submit, test_site

PROJECT, OWNER, ACCOUNT = "ai-forking", "ik2619", "123456789012"
BUCKET = f"{PROJECT}-{OWNER}-branchbench-results-{ACCOUNT}-us-east-1"
CIDR = "203.0.113.9/32"
DAY = "20261129"
SYSTEMS = list(submit.REFERENCE_SYSTEMS)


def meta(system: str, hosted: str = "no") -> dict:
    return {"system": system.title(), "proprietary": "no", "hosted": hosted, "tuned": "no", "tags": ["Test"],
            "requirements": "", "credentials": []}


def make_engine(root: Path, *, smoke: bool = True) -> str:
    """A local repository laid out like BranchBench2. Return its URL."""
    files = {submit.MEASURE_SCRIPT: 'add("--system")\nadd("--phase")\nadd("--lane")\n' + ('add("--smoke")\n' if smoke else "")}
    for system in SYSTEMS:
        files[f"dblib/systems/{system}/system.json"] = json.dumps(meta(system))
        files[f"dblib/systems/{system}/connector.py"] = "raise SystemExit('a connector must never run on the controller')\n"
    files["dblib/systems/neon/system.json"] = json.dumps(meta("neon", hosted="yes"))
    files["dblib/systems/neon/connector.py"] = ""
    files["dblib/systems/notes/system.json"] = json.dumps(meta("notes"))  # a package without a connector
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text)
    for command in (["init", "--quiet", "--initial-branch", "main"], ["add", "--all"],
                    ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
                     "commit", "--quiet", "--message", "engine"]):
        subprocess.run(["git", "-C", str(root), *command], check=True, capture_output=True)
    return f"file://{root}"


def records(system: str, count: int = 2) -> dict[str, str]:
    """The record files of one measured system, as its worker holds them."""
    names = [f"{system}/verbs/{DAY}/bb_{index:08x}.json" for index in range(count)]
    return {name: json.dumps({"system": system, "record": name}) for name in names}


class Cloud:
    """The in-memory AWS of the runner lifecycle tests, plus the results bucket.

    The bucket follows the real policy: a put needs If-None-Match, and a key that
    exists is never replaced.
    """

    def __init__(self) -> None:
        self.legacy = test_site.AwsRunnerLifecycle()
        self.legacy.calls = []
        self.legacy.cloud = {
            "account_id": ACCOUNT, "instances": [], "volumes": [], "sgs": [], "rules": [], "keys": [],
            "buckets": {BUCKET}, "bucket_objects": {},
            "bucket_tags": {BUCKET: [{"Key": "Purpose", "Value": "BranchBench2-results"}]},
        }
        self.lock = threading.Lock()
        self.objects: dict[str, bytes] = {}  # key -> body, in upload order
        self.refuse_launch = ""  # the end of a stack name
        self.refuse_put = ""  # a part of a key

    @property
    def calls(self) -> list[list[str]]:
        return self.legacy.calls

    @property
    def state(self) -> dict:
        return self.legacy.cloud

    def run(self, command: list[str], **options) -> subprocess.CompletedProcess:
        def answer(code: int, out: str = "", err: str = "") -> subprocess.CompletedProcess:
            self.calls.append(command)
            return subprocess.CompletedProcess(command, code, stdout=out, stderr=err)

        with self.lock:
            if "get-parameter" in command:
                return answer(254, err="An error occurred (AccessDeniedException) when calling the GetParameter operation")
            if "describe-images" in command:
                images = [{"ImageId": "ami-older", "CreationDate": "2026-01-01T00:00:00.000Z"},
                          {"ImageId": "ami-newest", "CreationDate": "2026-11-01T00:00:00.000Z"}]
                return answer(0, json.dumps({"Images": images}))
            if "run-instances" in command and self.refuse_launch:
                stack = re.search(r"Key=Stack,Value=([^}]+)", " ".join(command))[1]
                if stack.endswith(self.refuse_launch):
                    return answer(254, err="An error occurred (InsufficientInstanceCapacity)")
            if "put-object" in command:
                key = command[command.index("--key") + 1]
                if command[command.index("--if-none-match") + 1] != "*" or key in self.objects:
                    return answer(254, err="An error occurred (PreconditionFailed) when calling the PutObject operation")
                if self.refuse_put and self.refuse_put in key:
                    return answer(254, err="An error occurred (AccessDenied) when calling the PutObject operation")
                self.objects[key] = Path(command[command.index("--body") + 1]).read_bytes()
                return answer(0, "{}")
            if "get-object" in command:
                key = command[command.index("--key") + 1]
                tail = command[:-2] if len(command) >= 2 and command[-2] == "--output" else command
                target = Path(tail[-1])
                if key not in self.objects:
                    return answer(254, err="An error occurred (NoSuchKey)")
                target.write_bytes(self.objects[key])
                return answer(0, "{}")
            return self.legacy.fake_aws_runner(command, **options)

    def alive(self) -> list[str]:
        return [item["InstanceId"] for item in self.state["instances"] if item["State"]["Name"] != "terminated"]


class Process:
    """One fake ssh or rsync process."""

    def __init__(self, code: int, before_exit=None) -> None:
        self.returncode = code
        self.before_exit = before_exit
        self.terminated = threading.Event()

    def wait(self, timeout: float | None = None) -> int:
        if self.before_exit:
            self.before_exit(self)
        return self.returncode

    def terminate(self) -> None:
        self.returncode = -signal.SIGTERM
        self.terminated.set()


class DetachedWorkers:
    """Fake ssh and rsync sessions modelling independent detached EC2 workers."""

    def __init__(self, held: dict[str, dict[str, str]], *, exit_codes: dict[str, int] | None = None,
                 booted: bool = True, running_systems: set[str] | None = None,
                 rsync_fail: set[str] | None = None, ssh_error: set[str] | None = None) -> None:
        self.held = held
        self.exit_codes = exit_codes or {}
        self.booted = booted
        self.running = set(running_systems or ())
        self.rsync_fail = set(rsync_fail or ())
        self.ssh_error = set(ssh_error or ())
        self.scripts: dict[str, str] = {}
        self.by_ip: dict[str, str] = {}
        self.options: list[dict] = []
        self.lock = threading.Lock()

    def _ip_of(self, command: list[str]) -> str:
        for token in command:
            if token.startswith("ubuntu@"):
                return token.split("@", 1)[1].split(":", 1)[0]
        return ""

    def spawn(self, command: list[str], **options) -> Process:
        self.options.append(options)
        stdout = options.get("stdout")
        stdin = options.get("stdin")
        if command[0] == "rsync":
            dest = Path(command[-1])
            src = command[-2]
            if src.endswith(submit.REMOTE_LOG):
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text("remote worker log line\n", encoding="utf-8")
                return Process(0)
            system = dest.parent.name
            if system in self.rsync_fail:
                return Process(255)
            included_lanes = {
                token.removeprefix(f"--include=/{system}/").removesuffix("/***")
                for token in command
                if token.startswith(f"--include=/{system}/") and token.endswith("/***")
            }
            for name, body in self.held.get(system, {}).items():
                parts = Path(name).parts
                if len(parts) >= 2 and parts[0] == system and parts[1] not in included_lanes:
                    continue
                (dest / name).parent.mkdir(parents=True, exist_ok=True)
                (dest / name).write_text(body, encoding="utf-8")
            return Process(0)

        ip = self._ip_of(command)
        remote = command[-1]
        if remote.startswith("test -f"):
            return Process(0 if self.booted else 255)
        if "nohup setsid" in remote:
            script = stdin.read().decode("utf-8") if hasattr(stdin, "read") else ""
            match = re.search(r"--system (\w+)", script)
            assert match is not None, script
            system = match[1]
            with self.lock:
                self.scripts[system] = script
                self.by_ip[ip] = system
            return Process(0)
        if "EXIT=" in remote and "---LOG---" in remote:
            with self.lock:
                system = self.by_ip.get(ip, "")
            if system in self.ssh_error:
                if stdout:
                    stdout.write(b"ssh: connect to host timed out\n")
                    stdout.flush()
                return Process(255)
            still_running = system in self.running
            exit_str = "" if still_running else str(self.exit_codes.get(system, 0))
            alive = "yes" if still_running else "no"
            files = len(self.held.get(system, {}))
            payload = f"EXIT={exit_str}\nALIVE={alive}\nFILES={files}\n---LOG---\n[{system}] step ok\n".encode()
            if stdout:
                stdout.write(payload)
                stdout.flush()
            return Process(0)
        if "cloud-init-output.log" in remote:
            if stdout:
                stdout.write(b"cloud-init diagnostic tail\n")
                stdout.flush()
            return Process(0)
        return Process(0)


class Batch(unittest.TestCase):
    """Detached start / status / collect against the in-memory cloud."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.engine_root = Path(tempfile.mkdtemp())
        cls.addClassCleanup(shutil.rmtree, cls.engine_root)
        cls.engine = make_engine(cls.engine_root)
        cls.sha = subprocess.run(["git", "-C", str(cls.engine_root), "rev-parse", "HEAD"], check=True,
                                 capture_output=True, text=True).stdout.strip()

    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        self.runs = self.root / "runs"
        self.cloud = Cloud()
        self.aws = aws_runner.AwsCli(region="us-east-1", runner=self.cloud.run)

    def plan(self, phase: str, systems: list[str] | None = None) -> submit.Plan:
        args = submit.build_parser().parse_args([
            "start", phase, "--systems", ",".join(systems or SYSTEMS), "--daplab-project", PROJECT,
            "--owner", OWNER, "--daplab-account-id", ACCOUNT, "--ssh-cidr", CIDR])
        return submit.make_plan(args, self.engine, self.root)

    def run_start(self, plan: submit.Plan, workers: DetachedWorkers) -> tuple[int, str, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code, batch = submit.start(plan, self.aws, runs_dir=self.runs, spawn=workers.spawn)
        return code, batch, output.getvalue()

    def run_collect(self, batch: str, workers: DetachedWorkers, **kwargs) -> tuple[int, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = submit.collect(batch, self.aws, runs_dir=self.runs, spawn=workers.spawn, **kwargs)
        return code, output.getvalue()

    def keys(self, system: str) -> list[str]:
        return [key for key in self.cloud.objects if re.search(rf"/manual/[^/]+/{system}[/.]", key)]

    def assert_nothing_left(self) -> None:
        self.assertEqual(self.cloud.alive(), [])
        for kind in ("volumes", "sgs", "rules", "keys"):
            self.assertEqual(self.cloud.state[kind], [], kind)
        leftovers = sorted(path.name for path in self.runs.iterdir() if path.name not in ("submit", "batches"))
        self.assertEqual(leftovers, [], "no key file and no aws state file stays on the controller")
        self.assertEqual(self.cloud.state["buckets"], {BUCKET}, "the results bucket is never created or removed")

    def test_start_launches_six_detached_workers_then_status_and_collect_publish_all(self) -> None:
        plan = self.plan("alpha")
        workers = DetachedWorkers({system: records(system) for system in SYSTEMS}, running_systems=set(SYSTEMS))
        code, batch, start_out = self.run_start(plan, workers)
        self.assertEqual(code, 0, start_out)
        self.assertRegex(batch, r"\A[0-9a-f]{32}\Z")
        self.assertEqual(len(self.cloud.alive()), 6, "detached start leaves all six EC2 workers running")
        self.assertEqual(self.cloud.objects, {}, "start uploads nothing")

        launches = [call for call in self.cloud.calls if "run-instances" in call]
        self.assertEqual(len(launches), 6)
        for call in launches:
            self.assertEqual(call[call.index("--instance-type") + 1], "t3a.xlarge")
            self.assertIn("Key=Phase,Value=alpha", " ".join(call))
            self.assertEqual(call[call.index("--image-id") + 1], "ami-newest")
            self.assertNotIn("--iam-instance-profile", call)
            self.assertEqual(call[call.index("--instance-initiated-shutdown-behavior") + 1], "terminate")
            disks = json.loads(call[call.index("--block-device-mappings") + 1])
            self.assertEqual([(disk["Ebs"]["VolumeSize"], disk["Ebs"]["VolumeType"]) for disk in disks],
                             [(64, "gp3"), (64, "gp3")])

        self.assertEqual(sorted(workers.scripts), sorted(SYSTEMS))
        for system, script in workers.scripts.items():
            self.assertIn(f"git clone --quiet {self.engine} /home/ubuntu/BranchBench2", script)
            self.assertIn(f"git checkout --quiet --detach {self.sha}", script)
            self.assertIn(f"scripts/ci/measure.py --system {system} --phase alpha --lane micro --smoke "
                          "--output /home/ubuntu/board --machine aws-alpha-t3a.xlarge-us-east-1", script)

        # Status works with a short batch prefix and never mutates AWS.
        status_out = io.StringIO()
        with contextlib.redirect_stdout(status_out):
            summary = submit.status(batch[:12], self.aws, runs_dir=self.runs, spawn=workers.spawn)
        self.assertEqual(summary["batch"], batch)
        self.assertTrue(summary["vm_shutdown_at"])
        for system in SYSTEMS:
            self.assertTrue(summary["workers"][system]["alive"])
            self.assertFalse(summary["workers"][system]["finished"])

        # Collect while 4 are still running publishes only the 2 finished ones and leaves the other 4 alive.
        workers.running -= {"dolt", "seekdb"}
        c_code, c_out = self.run_collect(batch[:12], workers)
        self.assertEqual(c_code, 0, c_out)
        self.assertEqual(len(self.cloud.alive()), 4)
        self.assertEqual(sorted(k for k in self.cloud.objects if k.startswith("completed/")),
                         [f"completed/manual/{batch}/dolt.json", f"completed/manual/{batch}/seekdb.json"])
        self.assertIn("still running:", c_out)

        # Collect --wait finishes the remaining 4 once they complete.
        def finish_rest(_sec: float) -> None:
            workers.running.clear()

        c_code, c_out = self.run_collect(batch, workers, wait_all=True, poll_sec=1, sleeper=finish_rest)
        self.assertEqual(c_code, 0, c_out)
        self.assertIn(f"batch {batch}: 6 of 6 published", c_out)

        for system in SYSTEMS:
            held = records(system)
            prefix = f"runs/manual/{batch}/{system}/"
            marker = f"completed/manual/{batch}/{system}.json"
            self.assertEqual(self.keys(system), [*(prefix + name for name in sorted(held)), marker])
            self.assertEqual(json.loads(self.cloud.objects[marker]), {
                "phase": "alpha", "system": system, "meta": meta(system), "engine_sha": self.sha, "files": sorted(held)})

        # Importer fetches all six manual runs cleanly.
        bucket = self.root / "bucket"
        for key, body in self.cloud.objects.items():
            (bucket / key).parent.mkdir(parents=True, exist_ok=True)
            (bucket / key).write_bytes(body)
        state = import_results.State(self.root / "import-state")
        state.root.mkdir()
        self.assertEqual(import_results.fetch_new(import_results.DirectoryBucket(bucket), state), [])
        fetched = import_results.receipts(state)
        self.assertEqual([(m.run, m.attempt, m.system) for m, _ in fetched],
                         [("manual", batch, system) for system in sorted(SYSTEMS)])
        self.assert_nothing_left()

    def test_interrupt_during_collect_wait_never_stops_or_removes_running_ec2_workers(self) -> None:
        plan = self.plan("prod", ["dolt", "file_copy"])
        workers = DetachedWorkers({s: records(s) for s in ("dolt", "file_copy")}, running_systems={"dolt", "file_copy"})
        code, batch, _ = self.run_start(plan, workers)
        self.assertEqual(code, 0)
        self.assertEqual(len(self.cloud.alive()), 2)

        def interrupt_sleep(_sec: float) -> None:
            raise KeyboardInterrupt

        c_code, c_out = self.run_collect(batch, workers, wait_all=True, poll_sec=1, sleeper=interrupt_sleep)
        self.assertEqual(c_code, 130, c_out)
        self.assertEqual(len(self.cloud.alive()), 2, "interrupting collect --wait must not touch running EC2 workers")
        self.assertIn("still-running EC2 workers were not touched", c_out)

    def test_transient_rsync_or_ssh_error_keeps_finished_worker_alive_for_retry(self) -> None:
        plan = self.plan("prod", ["dolt"])
        workers = DetachedWorkers({"dolt": records("dolt")}, ssh_error={"dolt"})
        code, batch, _ = self.run_start(plan, workers)
        self.assertEqual(code, 0)

        # Transient SSH error leaves worker alive.
        c_code, _ = self.run_collect(batch, workers)
        self.assertEqual(c_code, 0)
        self.assertEqual(len(self.cloud.alive()), 1)

        # Transient rsync failure after exit 0 also leaves worker alive so results are not destroyed.
        workers.ssh_error.clear()
        workers.rsync_fail.add("dolt")
        c_code, c_out = self.run_collect(batch, workers)
        self.assertEqual(c_code, 0, c_out)
        self.assertEqual(len(self.cloud.alive()), 1)
        self.assertIn("worker kept alive so collect can retry", c_out)

        # Retry succeeds, publishes, and cleans up.
        workers.rsync_fail.clear()
        c_code, c_out = self.run_collect(batch, workers)
        self.assertEqual(c_code, 0, c_out)
        self.assertIn(f"completed/manual/{batch}/dolt.json", self.cloud.objects)
        self.assert_nothing_left()

    def test_failed_upload_resumes_from_local_pulled_board_without_ec2_and_preserves_immutability(self) -> None:
        plan = self.plan("prod", ["file_copy"])
        workers = DetachedWorkers({"file_copy": records("file_copy", count=3)})
        code, batch, _ = self.run_start(plan, workers)
        self.assertEqual(code, 0)

        self.cloud.refuse_put = "/file_copy/file_copy/verbs/20261129/bb_00000001.json"
        c_code, c_out = self.run_collect(batch, workers)
        self.assertEqual(c_code, 1, c_out)
        self.assertIn("UPLOAD FAILED", c_out)
        self.assertEqual(self.cloud.alive(), [], "worker is removed once valid records are safely pulled locally")
        self.assertEqual(self.keys("file_copy"), [f"runs/manual/{batch}/file_copy/file_copy/verbs/{DAY}/bb_00000000.json"])

        # Re-running collect resumes from local board/, accepts byte-identical bb_00000000.json, uploads rest + marker.
        self.cloud.refuse_put = ""
        c_code, c_out = self.run_collect(batch, workers)
        self.assertEqual(c_code, 0, c_out)
        self.assertEqual(len(self.keys("file_copy")), 4)
        self.assertIn(f"completed/manual/{batch}/file_copy.json", self.cloud.objects)
        self.assert_nothing_left()

    def test_failed_launch_and_failed_run_preserve_logs_and_publish_healthy_systems(self) -> None:
        plan = self.plan("prod", ["dolt", "matrixone", "seekdb"])
        self.cloud.refuse_launch = "-matrixone"
        workers = DetachedWorkers({s: records(s) for s in ("dolt", "matrixone", "seekdb")}, exit_codes={"seekdb": 1})
        s_code, batch, s_out = self.run_start(plan, workers)
        self.assertEqual(s_code, 1, s_out)
        self.assertEqual(len(self.cloud.alive()), 2, "matrixone failed and was cleaned up; dolt and seekdb stay running")

        c_code, c_out = self.run_collect(batch, workers)
        self.assertEqual(c_code, 1, c_out)
        self.assertEqual(sorted(k for k in self.cloud.objects if k.startswith("completed/")),
                         [f"completed/manual/{batch}/dolt.json"])
        scratch = self.runs / "submit" / batch / "seekdb"
        self.assertTrue((scratch / "worker.log").is_file())
        self.assertTrue((scratch / "cloud-init.tail.log").is_file())
        self.assertEqual(len(list((scratch / "board").rglob("*.json"))), 2)
        self.assert_nothing_left()

    def test_bootstrap_timeout_removes_failed_worker(self) -> None:
        plan = self.plan("alpha", ["dolt"])
        workers = DetachedWorkers({"dolt": records("dolt")}, booted=False)
        with mock.patch.object(submit, "BOOT_TIMEOUT_SEC", 0), mock.patch.object(submit, "BOOT_POLL_SEC", 0):
            code, _, output = self.run_start(plan, workers)
        self.assertEqual(code, 1)
        self.assertIn("[dolt] LAUNCH FAILED: the worker did not finish its bootstrap", output)
        self.assert_nothing_left()

    def test_unremovable_worker_prints_scoped_collapse_hint_and_retries_on_next_collect(self) -> None:
        plan = self.plan("prod", ["dolt"])
        workers = DetachedWorkers({"dolt": records("dolt")})
        code, batch, _ = self.run_start(plan, workers)
        self.assertEqual(code, 0)
        with mock.patch.object(aws_runner, "collapse", side_effect=aws_runner.AwsError("ec2 is unavailable")):
            c_code, c_out = self.run_collect(batch, workers)
        self.assertEqual(c_code, 1)
        self.assertIn(f"completed/manual/{batch}/dolt.json", self.cloud.objects)
        self.assertIn("./leaderboard/aws_runner.sh collapse --keep-bucket --keep-local-site --phase prod --profile daplab "
                      f"--daplab-project {PROJECT} --owner {OWNER} --daplab-account-id {ACCOUNT} "
                      f"--stack manual-prod-{batch[:12]}-dolt", c_out)

        # Next collect finishes removal without re-uploading.
        c_code, _ = self.run_collect(batch, workers)
        self.assertEqual(c_code, 0)
        self.assert_nothing_left()

    def test_a_published_object_is_never_replaced_with_different_bytes(self) -> None:
        plan = self.plan("alpha", ["dolt"])
        board = self.root / "dolt" / "board"
        for name, body in records("dolt").items():
            (board / name).parent.mkdir(parents=True, exist_ok=True)
            (board / name).write_text(body)
        batch = "0" * 32
        submit.publish(plan, batch, "dolt", board, self.aws)
        before = dict(self.cloud.objects)
        # Same bytes succeed idempotently.
        submit.publish(plan, batch, "dolt", board, self.aws)
        # Different bytes are refused.
        (board / f"dolt/verbs/{DAY}/bb_00000000.json").write_text('{"changed": true}')
        with self.assertRaisesRegex(aws_runner.AwsError, "PreconditionFailed"):
            submit.publish(plan, batch, "dolt", board, self.aws)
        self.assertEqual(self.cloud.objects, before)

    def test_transient_describe_instances_error_does_not_abort_collect_wait(self) -> None:
        plan = self.plan("prod", ["dolt", "file_copy"])
        workers = DetachedWorkers({s: records(s) for s in ("dolt", "file_copy")})
        code, batch, _ = self.run_start(plan, workers)
        self.assertEqual(code, 0)

        calls = {"describe": 0}
        real_run = self.cloud.run

        def flaky_aws(command: list[str], **options) -> subprocess.CompletedProcess:
            if "describe-instances" in command and calls["describe"] < 2:
                calls["describe"] += 1
                return subprocess.CompletedProcess(command, 254, stdout="", stderr="RequestLimitExceeded")
            return real_run(command, **options)

        flaky_cli = aws_runner.AwsCli(region="us-east-1", runner=flaky_aws)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            c_code = submit.collect(batch, flaky_cli, wait_all=True, poll_sec=0, runs_dir=self.runs,
                                    spawn=workers.spawn, sleeper=lambda _: None)
        self.assertEqual(c_code, 0, out.getvalue())
        self.assertIn("probe failed", out.getvalue())
        self.assertIn(f"batch {batch}: 2 of 2 published", out.getvalue())
        self.assert_nothing_left()

    def test_launching_state_and_failed_log_pull_keep_workers_alive(self) -> None:
        plan = self.plan("prod", ["dolt"])
        workers = DetachedWorkers({"dolt": records("dolt")}, exit_codes={"dolt": 1})
        code, batch, _ = self.run_start(plan, workers)
        self.assertEqual(code, 0)

        # Worker in `launching` state must not be collapsed by collect.
        manifest = submit.load_manifest(self.runs, batch)
        saved_state = dict(manifest["workers"]["dolt"])
        manifest["workers"]["dolt"]["state"] = "launching"
        manifest["workers"]["dolt"]["instance_id"] = ""
        submit.save_manifest(manifest, self.runs)
        c_code, c_out = self.run_collect(batch, workers)
        self.assertEqual(c_code, 0, c_out)
        self.assertEqual(len(self.cloud.alive()), 1)
        self.assertIn("still in state 'launching'", c_out)

        # Restore `running` and fail worker.log rsync: failed worker stays alive for diagnostics retry.
        manifest["workers"]["dolt"] = saved_state
        submit.save_manifest(manifest, self.runs)
        real_spawn = workers.spawn

        def fail_log_rsync(command: list[str], **options) -> Process:
            if command[0] == "rsync" and command[-2].endswith(submit.REMOTE_LOG):
                return Process(255)
            return real_spawn(command, **options)

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            c_code = submit.collect(batch, self.aws, runs_dir=self.runs, spawn=fail_log_rsync)
        self.assertEqual(c_code, 0, out.getvalue())
        self.assertEqual(len(self.cloud.alive()), 1)
        self.assertIn("worker.log pull failed", out.getvalue())

    def test_concurrent_batch_lock_refuses_second_collect_and_empty_describe_is_unknown(self) -> None:
        batch = "1" * 32
        with submit.batch_lock(self.runs, batch), self.assertRaisesRegex(submit.SubmitError, "already operating"):
            with submit.batch_lock(self.runs, batch):
                pass
        empty_aws = aws_runner.AwsCli(
            region="us-east-1",
            runner=lambda cmd, **_: subprocess.CompletedProcess(cmd, 0, stdout='{"Reservations": []}', stderr=""),
        )
        self.assertEqual(submit.describe_instance(empty_aws, "i-1234", "1.2.3.4"), ("unknown", "1.2.3.4"))


class RealSessions(unittest.TestCase):
    def test_stop_ends_a_running_process_and_refuses_a_new_one(self) -> None:
        sessions = submit.Sessions()
        started = threading.Event()
        codes: list[int] = []

        def session() -> None:
            with tempfile.TemporaryFile() as log:
                started.set()
                codes.append(sessions.run(["sleep", "30"], log))

        thread = threading.Thread(target=session)
        thread.start()
        started.wait()
        while not sessions._running:
            started.wait(0.01)
        sessions.stop()
        thread.join(timeout=10)
        self.assertEqual(codes, [-signal.SIGTERM])
        with tempfile.TemporaryFile() as log, self.assertRaisesRegex(submit.SubmitError, "interrupted"):
            sessions.run(["true"], log)

    def test_a_session_writes_its_output_to_the_log_and_reads_no_terminal_input(self) -> None:
        with tempfile.TemporaryFile() as log:
            code = submit.Sessions().run(["sh", "-c", "cat; echo out; echo err >&2; exit 3"], log)
            log.seek(0)
            self.assertEqual((code, log.read()), (3, b"out\nerr\n"))

    def test_a_timed_out_session_returns_124_instead_of_raising(self) -> None:
        with tempfile.TemporaryFile() as log:
            code = submit.Sessions().run(["sleep", "30"], log, timeout=0.05)
            self.assertEqual(code, 124)


class Records(unittest.TestCase):
    def setUp(self) -> None:
        self.board = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.board)

    def write(self, name: str, text: str = "{}") -> None:
        (self.board / name).parent.mkdir(parents=True, exist_ok=True)
        (self.board / name).write_text(text)

    def test_only_record_names_of_the_system_are_accepted(self) -> None:
        names = [
            f"dolt/dataops/{DAY}/bb_0a1b2c3d.json",
            f"dolt/macro/{DAY}/bb_0a1b2c3d.json",
            f"dolt/macro/{DAY}/campaign_0a1b2c3d.json",
            f"dolt/verbs/{DAY}/bb_0a1b2c3d.json",
        ]
        for name in names:
            self.write(name)
        self.write(f"dolt/macro/{DAY}/bb_0a1b2c3d.json.tmp", "partial")
        self.assertEqual(submit.record_names(self.board, "dolt"), names)
        for wrong in (f"seekdb/verbs/{DAY}/bb_0a1b2c3d.json", f"dolt/verbs/{DAY}/worker.json", f"dolt/other/{DAY}/bb_0a1b2c3d.json"):
            with self.subTest(wrong):
                self.write(wrong)
                with self.assertRaisesRegex(submit.SubmitError, "not records of dolt"):
                    submit.record_names(self.board, "dolt")
                (self.board / wrong).unlink()
        workers = DetachedWorkers({
            "dolt": {f"dolt/dataops/{DAY}/bb_0a1b2c3d.json": json.dumps({"suite": "dataops-1"})},
        })
        pull_root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, pull_root)
        scratch = pull_root / "dolt"
        scratch.mkdir()
        board_rc, log_rc = submit.pull_worker_artifacts(
            "dolt", "192.0.2.10", pull_root / "k.pem", scratch, submit.Sessions(workers.spawn), failed=False)
        self.assertEqual((board_rc, log_rc), (0, 0))
        self.assertEqual(submit.record_names(scratch / "board", "dolt"), [f"dolt/dataops/{DAY}/bb_0a1b2c3d.json"])

    def test_no_record_and_a_broken_record_stop_the_publication(self) -> None:
        with self.assertRaisesRegex(submit.SubmitError, "holds no record"):
            submit.record_names(self.board, "dolt")
        self.write(f"dolt/verbs/{DAY}/bb_0a1b2c3d.json", '{"cut": ')
        with self.assertRaisesRegex(submit.SubmitError, "is not a JSON object"):
            submit.record_names(self.board, "dolt")


class Command(unittest.TestCase):
    """The command line up to the launch. Nothing here may reach AWS."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.root = Path(tempfile.mkdtemp())
        cls.addClassCleanup(shutil.rmtree, cls.root)
        (cls.root / "smoke").mkdir()
        (cls.root / "plain").mkdir()
        cls.engine = make_engine(cls.root / "smoke")
        cls.engine_without_smoke = make_engine(cls.root / "plain", smoke=False)

    def main(self, *argv: str, engine: str | None = None) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(submit, "ENGINE_URL", engine or self.engine), \
                mock.patch.object(submit, "aws_cli", side_effect=AssertionError("no AWS call before a launch")), \
                mock.patch.object(submit, "Sessions", side_effect=AssertionError("no session before a launch")), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = submit.main(["start", *argv, "--ssh-cidr", CIDR])
        return code, out.getvalue(), err.getvalue()

    def test_a_dry_run_prints_the_real_plan_of_the_six_reference_systems(self) -> None:
        for phase, hardware, deadline in (
                ("alpha", {"instance_type": "t3a.xlarge", "vcpus": 4, "root_gb": 64, "data_gb": 64}, {"measure": 300, "vm_shutdown": 345}),
                ("prod", {"instance_type": "c8i.4xlarge", "vcpus": 16, "root_gb": 64, "data_gb": 500}, {"measure": 600, "vm_shutdown": 645})):
            with self.subTest(phase):
                code, out, err = self.main(phase, "--dry-run")
                self.assertEqual((code, err), (0, ""))
                plan = json.loads(out)
                self.assertTrue(plan["dry_run"])
                self.assertEqual(plan["mode"], "detached")
                self.assertEqual(plan["engine"]["ref"], "refs/heads/main")
                self.assertRegex(plan["engine"]["sha"], r"\A[0-9a-f]{40}\Z")
                self.assertEqual(plan["hardware"], {**hardware, "volume_type": "gp3", "region": "us-east-1",
                                                    "machine": f"aws-{phase}-{hardware['instance_type']}-us-east-1"})
                self.assertEqual(plan["deadline_min"], deadline)
                self.assertEqual(plan["aws"], {"account_id": "920736616554", "daplab_project": "db-forking",
                                               "owner": "ik2619", "ssh_cidr": CIDR})
                bucket = "s3://db-forking-ik2619-branchbench-results-920736616554-us-east-1"
                self.assertEqual(plan["records"], f"{bucket}/runs/manual/<batch>/<system>/<system>/{{macro,verbs,dataops}}/<YYYYMMDD>/<record>.json")
                self.assertEqual(plan["marker"], f"{bucket}/completed/manual/<batch>/<system>.json")
                self.assertEqual([worker["system"] for worker in plan["workers"]],
                                 ["chronos", "dolt", "dolt_mysql", "file_copy", "matrixone", "seekdb"])
                workload = "--phase alpha --lane micro --smoke" if phase == "alpha" else "--phase prod --lane all"
                for worker in plan["workers"]:
                    self.assertEqual(worker["measure"], f"uv run --frozen python scripts/ci/measure.py --system {worker['system']} "
                                     f"{workload} --output /home/ubuntu/board --machine {plan['hardware']['machine']}")
                self.assertEqual(plan["worker_script"]["chronos"][-3].split("uv run", 1)[1], plan["workers"][0]["measure"][len("uv run"):])
                self.assertNotIn("AWS_", out)

    def test_a_request_that_cannot_run_is_refused_before_any_aws_call(self) -> None:
        cases = (
            (("alpha", "--systems", "dolt,neon"), None, "neon is not a self-hosted system"),
            (("alpha", "--systems", "notes"), None, "notes is not a system package with a connector"),
            (("alpha", "--systems", "ik_missing"), None, "ik_missing is not a system package with a connector"),
            (("alpha",), self.engine_without_smoke, "does not know --smoke"),
            (("prod", "--daplab-account-id", "1234"), None, "12-digit"),
        )
        for argv, engine, reason in cases:
            with self.subTest(argv):
                code, out, err = self.main(*argv, engine=engine)
                self.assertEqual((code, out), (2, ""))
                self.assertIn(reason, err)
        code, _, err = self.main("prod", "--dry-run", engine=self.engine_without_smoke)
        self.assertEqual((code, err), (0, ""), "prod does not need --smoke")

    def test_the_measured_commit_is_read_as_git_objects_and_never_checked_out(self) -> None:
        scratch = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, scratch)
        sha, systems = submit.read_engine(self.engine, "alpha", ["dolt"], scratch / "engine.git")
        self.assertEqual(systems, {"dolt": meta("dolt")})
        self.assertEqual(subprocess.run(["git", "--git-dir", str(scratch / "engine.git"), "rev-parse", "--is-bare-repository"],
                                        capture_output=True, text=True).stdout.strip(), "true")
        self.assertEqual([path.name for path in scratch.rglob("connector.py")], [])
        self.assertRegex(sha, r"\A[0-9a-f]{40}\Z")


class Credentials(unittest.TestCase):
    KEYS = {"Version": 1, "AccessKeyId": "AKIAEXAMPLEKEYID", "SecretAccessKey": "example-secret-value"}

    def cli(self, exported: dict, code: int = 0):
        calls: list[tuple[list[str], dict]] = []

        def runner(command: list[str], **options) -> subprocess.CompletedProcess:
            calls.append((command, options))
            if "export-credentials" in command:
                return subprocess.CompletedProcess(command, code, stdout=json.dumps(exported), stderr="the vault is locked")
            return subprocess.CompletedProcess(command, 0, stdout="{}", stderr="")

        return runner, calls

    def test_the_profile_is_resolved_once_and_only_aws_children_get_the_keys(self) -> None:
        runner, calls = self.cli(self.KEYS)
        with mock.patch.dict(os.environ, {"AWS_PROFILE": "other", "AWS_SESSION_TOKEN": "stale"}):
            aws = submit.aws_cli("daplab", 400, runner=runner)
            for _ in range(3):
                aws.call_json(["sts", "get-caller-identity"])
            self.assertNotIn("AWS_SECRET_ACCESS_KEY", os.environ)
        self.assertEqual(sum("export-credentials" in command for command, _ in calls), 1)
        for command, options in calls[1:]:
            self.assertEqual(options["env"]["AWS_ACCESS_KEY_ID"], "AKIAEXAMPLEKEYID")
            self.assertNotIn("AWS_PROFILE", options["env"])
            self.assertNotIn("AWS_SESSION_TOKEN", options["env"])
            self.assertTrue(options["start_new_session"])

    def test_keys_that_cannot_last_the_batch_and_a_failed_lookup_stop_before_a_launch(self) -> None:
        runner, _ = self.cli({**self.KEYS, "SessionToken": "token", "Expiration": "2026-01-01T00:00:00Z"})
        with self.assertRaisesRegex(submit.SubmitError, "expire at 2026-01-01"):
            submit.aws_cli("daplab", 400, runner=runner)
        runner, _ = self.cli({**self.KEYS, "SessionToken": "token", "Expiration": "2999-01-01T00:00:00+00:00"})
        aws = submit.aws_cli("daplab", 400, runner=runner)
        self.assertEqual(aws.runner.keywords["env"]["AWS_SESSION_TOKEN"], "token")


class WorkerScript(unittest.TestCase):
    def plan(self, phase: str) -> submit.Plan:
        identity = aws_runner.DaplabIdentity(PROJECT, OWNER, ACCOUNT)
        return submit.Plan(phase, submit.ENGINE_URL, "a" * 40, {"file_copy": meta("file_copy")}, identity, BUCKET, CIDR)

    def test_scripts_are_valid_bash_and_mount_before_measuring(self) -> None:
        probe_sql = submit.probe_command()
        for snippet in (submit.detach_command(), probe_sql):
            self.assertEqual(subprocess.run(["bash", "-n"], input=snippet, text=True, capture_output=True).stderr, "")
        self.assertLess(probe_sql.index(submit.REMOTE_PID), probe_sql.index(submit.REMOTE_EXIT),
                        "probe must check PID liveness BEFORE reading worker.exit to avoid exit race")
        for phase in submit.PHASES:
            with self.subTest(phase):
                script = submit.worker_script(self.plan(phase), "file_copy")
                self.assertEqual(subprocess.run(["bash", "-n"], input=script, text=True, capture_output=True).stderr, "")
                lines = script.splitlines()
                self.assertEqual(lines[0], "set -euxo pipefail")
                self.assertIn("status=1", lines)
                self.assertIn("trap write_exit EXIT", lines)
                self.assertLess(lines.index("trap write_exit EXIT"), lines.index(f'mv {submit.REMOTE_PID}.part {submit.REMOTE_PID}'))
                mounted = lines.index('sudo -n mount -o noatime "$data_dev" "$data_dir"')
                verified = lines.index('test "$(findmnt -n -o TARGET --target "$data_dir")" = "$data_dir"')
                self.assertLess(mounted, verified)
                self.assertEqual(lines[-4], "set +e")
                self.assertTrue(lines[-3].startswith('PGSQL_DATA_DIR="$data_dir" timeout --signal=TERM --kill-after=10m '))
                self.assertEqual(lines[-2], "status=$?")
                self.assertEqual(lines[-1], 'exit "$status"')
                self.assertIn('test "$(lsblk -dn -o TYPE "$data_dev")" = disk', lines)

    def test_sigterm_during_measurement_never_writes_exit_zero(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pid_file = Path(tmp) / "worker.pid"
            exit_file = Path(tmp) / "worker.exit"
            script = "\n".join([
                "set -euxo pipefail",
                "status=1",
                "write_exit() {",
                f'  printf "%s\\n" "$status" > {shlex.quote(str(exit_file))}.part',
                f"  mv {shlex.quote(str(exit_file))}.part {shlex.quote(str(exit_file))}",
                "}",
                "trap write_exit EXIT",
                f'printf "%s\\n" "$$" > {shlex.quote(str(pid_file))}.part',
                f"mv {shlex.quote(str(pid_file))}.part {shlex.quote(str(pid_file))}",
                "set +e",
                "sleep 30",
                "status=$?",
                'exit "$status"',
            ])
            proc = subprocess.Popen(["bash", "-c", script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                while not pid_file.is_file():
                    self.assertIsNone(proc.poll())
                proc.terminate()
                proc.wait(timeout=10)
            finally:
                if proc.poll() is None:
                    proc.kill()
            self.assertEqual(exit_file.read_text(encoding="utf-8").strip(), "1")

    def test_parse_probe_output_handles_malformed_and_log_markers(self) -> None:
        self.assertIsNone(submit.parse_probe_output("no header"))
        self.assertIsNone(submit.parse_probe_output("EXIT=abc\nALIVE=no\nFILES=0\n---LOG---\n"))
        parsed = submit.parse_probe_output("EXIT=0\nALIVE=no\nFILES=18\n---LOG---\n---LOG---\nEXIT=99\nline")
        self.assertEqual(parsed, (0, False, 18, "---LOG---\nEXIT=99\nline"))

    def test_the_script_relies_on_what_the_worker_bootstrap_provides(self) -> None:
        bootstrap = aws_runner.bootstrap_user_data()
        self.assertIn(f'mkfs.xfs -f -m crc=1,reflink=1 "$NVME_DEV"\n  mount -o noatime "$NVME_DEV" {submit.BOOT_MOUNT}\n', bootstrap)
        self.assertIn(f"chown -R ubuntu:ubuntu {submit.BOOT_MOUNT}\n", bootstrap)
        self.assertTrue(bootstrap.rstrip().endswith(f"touch {submit.READY_FILE}"))
        self.assertIn("set -euo pipefail; curl -LsSf https://astral.sh/uv/install.sh | sh", bootstrap)
        self.assertIn('"$HOME/.local/bin/uv" --version', bootstrap)


if __name__ == "__main__":
    unittest.main()
