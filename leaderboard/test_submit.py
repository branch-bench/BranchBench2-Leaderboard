"""Tests of the manual submission command, leaderboard.submit.

They call no AWS API and start no VM. AWS is the in-memory cloud of the alpha lifecycle
tests, with a results bucket that only creates objects. The engine is a local Git
repository. ssh and rsync are fake processes that act as the workers would.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import re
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
            return self.legacy.fake_aws_runner(command, **options)

    def alive(self) -> list[str]:
        return [item["InstanceId"] for item in self.state["instances"] if item["State"]["Name"] != "terminated"]


class Process:
    """One fake ssh or rsync process."""

    def __init__(self, code: int, before_exit=None) -> None:
        self.returncode = code
        self.before_exit = before_exit
        self.terminated = threading.Event()

    def wait(self) -> int:
        if self.before_exit:
            self.before_exit(self)
        return self.returncode

    def terminate(self) -> None:
        self.returncode = -signal.SIGTERM
        self.terminated.set()


class Workers:
    """Fake ssh and rsync sessions that act as the workers of one batch would."""

    def __init__(self, held: dict[str, dict[str, str]], *, measuring: int, exit_codes: dict[str, int] | None = None,
                 hang: bool = False, booted: bool = True) -> None:
        self.held = held  # system -> the JSON files that its worker holds
        self.exit_codes = exit_codes or {}
        self.hang = hang
        self.booted = booted
        self.scripts: dict[str, str] = {}
        self.options: list[dict] = []
        # Every measuring worker waits here, so the barrier opens only when all of them measure at the same time.
        self.together = threading.Barrier(measuring, timeout=30)
        self.hanging = threading.Semaphore(0)

    def measure(self, process: Process) -> None:
        self.together.wait()
        if self.hang:
            self.hanging.release()
            process.terminated.wait(timeout=30)

    def spawn(self, command: list[str], **options) -> Process:
        self.options.append(options)
        if command[0] == "rsync":
            board = Path(command[-1])
            for name, body in self.held.get(board.parent.name, {}).items():
                (board / name).parent.mkdir(parents=True, exist_ok=True)
                (board / name).write_text(body)
            return Process(0)
        remote = command[-1]
        if remote.startswith("test -f"):
            return Process(0 if self.booted else 255)
        system = re.search(r"--system (\w+)", remote)[1]
        self.scripts[system] = remote
        return Process(self.exit_codes.get(system, 0), self.measure)


class Batch(unittest.TestCase):
    """One batch against the in-memory cloud."""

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
            phase, "--systems", ",".join(systems or SYSTEMS), "--daplab-project", PROJECT, "--owner", OWNER,
            "--daplab-account-id", ACCOUNT, "--ssh-cidr", CIDR])
        return submit.make_plan(args, self.engine, self.root)

    def submit(self, plan: submit.Plan, workers: Workers) -> tuple[int, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = submit.run(plan, self.aws, runs_dir=self.runs, spawn=workers.spawn)
        return code, output.getvalue()

    def batch(self) -> str:
        """The one batch id that every uploaded key carries."""
        batches = {key.split("/")[2] for key in self.cloud.objects}
        self.assertEqual(len(batches), 1, batches)
        return batches.pop()

    def keys(self, system: str) -> list[str]:
        """The uploaded keys of one system, in upload order."""
        return [key for key in self.cloud.objects if re.search(rf"/manual/[^/]+/{system}[/.]", key)]

    def assert_nothing_left(self) -> None:
        self.assertEqual(self.cloud.alive(), [])
        for kind in ("volumes", "sgs", "rules", "keys"):
            self.assertEqual(self.cloud.state[kind], [], kind)
        self.assertEqual(sorted(path.name for path in self.runs.iterdir() if path.name != "submit"), [],
                         "no key file and no state file stays on the controller")
        self.assertEqual(self.cloud.state["buckets"], {BUCKET}, "the results bucket is never created or removed")

    def test_six_workers_measure_at_the_same_time_and_each_publishes_its_records_then_its_marker(self) -> None:
        plan = self.plan("alpha")
        workers = Workers({system: records(system) for system in SYSTEMS}, measuring=6)
        code, output = self.submit(plan, workers)
        self.assertEqual(code, 0, output)

        launches = [call for call in self.cloud.calls if "run-instances" in call]
        self.assertEqual(len(launches), 6)
        for call in launches:
            self.assertEqual(call[call.index("--instance-type") + 1], "t3a.xlarge")
            self.assertIn("Key=Phase,Value=alpha", " ".join(call))
            self.assertEqual(call[call.index("--image-id") + 1], "ami-newest", "SSM is denied, so DescribeImages names the AMI")
            self.assertNotIn("--iam-instance-profile", call, "a worker holds no AWS credential")
            self.assertEqual(call[call.index("--instance-initiated-shutdown-behavior") + 1], "terminate")
            disks = json.loads(call[call.index("--block-device-mappings") + 1])
            self.assertEqual([(disk["Ebs"]["VolumeSize"], disk["Ebs"]["VolumeType"]) for disk in disks],
                             [(64, "gp3"), (64, "gp3")])
        ingress = [call for call in self.cloud.calls if "authorize-security-group-ingress" in call]
        self.assertEqual({(call[call.index("--port") + 1], call[call.index("--cidr") + 1]) for call in ingress}, {("22", CIDR)})
        stacks = {re.search(r"Key=Stack,Value=([^}]+)", " ".join(call))[1] for call in launches}
        batch = self.batch()
        self.assertRegex(batch, r"\A[0-9a-f]{32}\Z")
        self.assertEqual(stacks, {f"manual-alpha-{batch[:12]}-{system.replace('_', '-')}" for system in SYSTEMS})

        # The barrier of the fake workers opened, so all six measured at the same time, at one commit.
        self.assertEqual(sorted(workers.scripts), sorted(SYSTEMS))
        for system, script in workers.scripts.items():
            self.assertIn(f"git clone --quiet {self.engine} /home/ubuntu/BranchBench2", script)
            self.assertIn(f"git checkout --quiet --detach {self.sha}", script)
            self.assertIn(f"scripts/ci/measure.py --system {system} --phase alpha --lane micro --smoke "
                          "--output /home/ubuntu/board --machine aws-alpha-t3a.xlarge-us-east-1", script)
        for options in workers.options:
            self.assertNotIn("env", options, "ssh and rsync get the environment of the controller, without AWS keys")
            self.assertTrue(options["start_new_session"])

        for system in SYSTEMS:
            held = records(system)
            prefix = f"runs/manual/{batch}/{system}/"
            marker = f"completed/manual/{batch}/{system}.json"
            self.assertEqual(self.keys(system), [*(prefix + name for name in sorted(held)), marker], "the marker is last")
            for name, body in held.items():
                self.assertEqual(self.cloud.objects[prefix + name].decode(), body)
            self.assertEqual(json.loads(self.cloud.objects[marker]), {
                "phase": "alpha", "system": system, "meta": meta(system), "engine_sha": self.sha, "files": sorted(held)})
        for call in self.cloud.calls:
            if "put-object" in call:
                self.assertEqual(call[call.index("--expected-bucket-owner") + 1], ACCOUNT)
                self.assertEqual(call[call.index("--content-type") + 1], "application/json")

        # The importer fetches every one of these runs through its marker.
        bucket = self.root / "bucket"
        for key, body in self.cloud.objects.items():
            (bucket / key).parent.mkdir(parents=True, exist_ok=True)
            (bucket / key).write_bytes(body)
        state = import_results.State(self.root / "import-state")
        state.root.mkdir()
        self.assertEqual(import_results.fetch_new(import_results.DirectoryBucket(bucket), state), [])
        fetched = import_results.receipts(state)
        self.assertEqual([(marker.run, marker.attempt, marker.system) for marker, _ in fetched],
                         [("manual", batch, system) for system in sorted(SYSTEMS)])
        self.assertEqual({receipt["status"] for _, receipt in fetched}, {"fetched"})

        self.assert_nothing_left()
        self.assertFalse((self.runs / "submit").exists() and any((self.runs / "submit").iterdir()),
                         "a published system leaves no scratch")
        self.assertIn(f"batch {batch}: 6 of 6 system(s) published", output)

    def test_a_failed_system_gets_no_marker_and_the_other_systems_still_publish(self) -> None:
        plan = self.plan("prod")
        held = {system: records(system, count=3) for system in SYSTEMS}
        held["chronos"][f"chronos/macro/{DAY}/notes.json"] = "{}"  # a JSON file that is not a record
        self.cloud.refuse_launch = "-matrixone"  # the launch itself fails
        self.cloud.refuse_put = "/file_copy/file_copy/verbs/20261129/bb_00000001.json"  # the second upload fails
        workers = Workers(held, measuring=5, exit_codes={"seekdb": 1})  # measure.py could not prove a clean host
        code, output = self.submit(plan, workers)
        self.assertEqual(code, 1, output)

        batch = self.batch()
        markers = sorted(key for key in self.cloud.objects if key.startswith("completed/"))
        self.assertEqual(markers, [f"completed/manual/{batch}/dolt.json", f"completed/manual/{batch}/dolt_mysql.json"])
        for system in ("dolt", "dolt_mysql"):
            self.assertEqual(len(self.keys(system)), 4, "three records and the marker")
        for system in ("chronos", "matrixone", "seekdb"):
            self.assertEqual(self.keys(system), [], f"{system} uploads nothing")
        self.assertEqual(self.keys("file_copy"), [f"runs/manual/{batch}/file_copy/file_copy/verbs/{DAY}/bb_00000000.json"],
                         "the upload before the failure stays under runs/, without a marker")

        launches = [call for call in self.cloud.calls if "run-instances" in call]
        self.assertEqual(len(launches), 6)
        for call in launches:
            self.assertEqual(call[call.index("--instance-type") + 1], "c8i.4xlarge")
            self.assertIn("Key=Phase,Value=prod", " ".join(call))
            self.assertNotIn("--credit-specification", call)
            disks = json.loads(call[call.index("--block-device-mappings") + 1])
            self.assertEqual([disk["Ebs"]["VolumeSize"] for disk in disks], [64, 500])
        self.assertEqual(len(self.cloud.state["instances"]), 5, "the refused launch created no instance")
        script = workers.scripts["dolt"]
        for line in ("sudo -n /sbin/shutdown -P +645", 'test "$(nproc)" -eq 16', "-eq $((500 * 1024 ** 3))",
                     "timeout --signal=TERM --kill-after=10m 600m uv run --frozen python scripts/ci/measure.py "
                     "--system dolt --phase prod --lane all --output /home/ubuntu/board "
                     "--machine aws-prod-c8i.4xlarge-us-east-1"):
            self.assertIn(line, script)

        # Every worker is removed, also the one whose launch failed after its key pair and security group.
        self.assert_nothing_left()
        scratch = self.runs / "submit" / batch
        self.assertEqual(sorted(path.name for path in scratch.iterdir()), ["chronos", "file_copy", "matrixone", "seekdb"],
                         "a failed system keeps its log and records, a published system does not")
        self.assertTrue((scratch / "seekdb" / "worker.log").is_file())
        self.assertEqual(len(list((scratch / "seekdb" / "board").rglob("*.json"))), 3, "the records of a failed run are pulled")
        for system, reason in (("chronos", "not records of chronos"), ("matrixone", "InsufficientInstanceCapacity"),
                               ("seekdb", "exit code 1"), ("file_copy", "AccessDenied")):
            self.assertRegex(output, rf"\[{system}\] FAILED, no marker: .*{reason}")
        self.assertIn(f"batch {batch}: 2 of 6 system(s) published; no marker for chronos, file_copy, matrixone, seekdb", output)

    def test_an_interrupt_stops_every_session_and_removes_every_worker(self) -> None:
        plan = self.plan("alpha")
        workers = Workers({system: records(system) for system in SYSTEMS}, measuring=6, hang=True)

        def interrupt() -> None:  # SIGTERM to the controller while all six workers measure
            if all(workers.hanging.acquire(timeout=30) for _ in SYSTEMS):
                signal.pthread_kill(threading.main_thread().ident, signal.SIGTERM)

        operator = threading.Thread(target=interrupt)
        operator.start()
        code, output = self.submit(plan, workers)
        operator.join()
        self.assertEqual(code, 130, output)
        self.assertEqual(len(self.cloud.state["instances"]), 6)
        self.assertEqual(self.cloud.objects, {}, "an interrupted measurement publishes nothing")
        self.assert_nothing_left()
        self.assertIn("interrupted: stopping the sessions and removing every worker", output)
        self.assertIn("0 of 6 system(s) published", output)

    def test_a_worker_that_never_finishes_its_bootstrap_is_removed_without_a_measurement(self) -> None:
        plan = self.plan("alpha", ["dolt"])
        workers = Workers({"dolt": records("dolt")}, measuring=1, booted=False)
        with mock.patch.object(submit, "BOOT_TIMEOUT_SEC", 0), mock.patch.object(submit, "BOOT_POLL_SEC", 0):
            code, output = self.submit(plan, workers)
        self.assertEqual(code, 1)
        self.assertIn("[dolt] FAILED, no marker: the worker did not finish its bootstrap", output)
        self.assertEqual((workers.scripts, self.cloud.objects), ({}, {}))
        self.assert_nothing_left()

    def test_a_worker_that_cannot_be_removed_is_reported_with_its_removal_command(self) -> None:
        plan = self.plan("prod", ["dolt"])
        workers = Workers({"dolt": records("dolt")}, measuring=1)
        with mock.patch.object(aws_runner, "collapse", side_effect=aws_runner.AwsError("ec2 is unavailable")):
            code, output = self.submit(plan, workers)
        self.assertEqual(code, 1, "a published system with a worker that is left is not a clean batch")
        batch = self.batch()
        self.assertIn(f"completed/manual/{batch}/dolt.json", self.cloud.objects, "the publication stays")
        self.assertIn("./leaderboard/aws_runner.sh collapse --keep-bucket --keep-local-site --phase prod --profile daplab "
                      f"--daplab-project {PROJECT} --owner {OWNER} --daplab-account-id {ACCOUNT} "
                      f"--stack manual-prod-{batch[:12]}-dolt", output)

    def test_a_published_object_is_never_replaced(self) -> None:
        plan = self.plan("alpha", ["dolt"])
        board = self.root / "dolt" / "board"
        for name, body in records("dolt").items():
            (board / name).parent.mkdir(parents=True, exist_ok=True)
            (board / name).write_text(body)
        batch = "0" * 32
        submit.publish(plan, batch, "dolt", board, self.aws)
        before = dict(self.cloud.objects)
        (board / f"dolt/verbs/{DAY}/bb_00000000.json").write_text('{"changed": true}')
        with self.assertRaisesRegex(aws_runner.AwsError, "PreconditionFailed"):
            submit.publish(plan, batch, "dolt", board, self.aws)
        self.assertEqual(self.cloud.objects, before)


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
        while not sessions._running:  # the child of the other thread is not started yet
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


class Records(unittest.TestCase):
    def setUp(self) -> None:
        self.board = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.board)

    def write(self, name: str, text: str = "{}") -> None:
        (self.board / name).parent.mkdir(parents=True, exist_ok=True)
        (self.board / name).write_text(text)

    def test_only_record_names_of_the_system_are_accepted(self) -> None:
        names = [f"dolt/macro/{DAY}/bb_0a1b2c3d.json", f"dolt/macro/{DAY}/campaign_0a1b2c3d.json", f"dolt/verbs/{DAY}/bb_0a1b2c3d.json"]
        for name in names:
            self.write(name)
        self.write(f"dolt/macro/{DAY}/bb_0a1b2c3d.json.tmp", "partial")  # not JSON by name: never uploaded
        self.assertEqual(submit.record_names(self.board, "dolt"), names)
        for wrong in (f"seekdb/verbs/{DAY}/bb_0a1b2c3d.json", f"dolt/verbs/{DAY}/worker.json", f"dolt/dataops/{DAY}/bb_0a1b2c3d.json"):
            with self.subTest(wrong):
                self.write(wrong)
                with self.assertRaisesRegex(submit.SubmitError, "not records of dolt"):
                    submit.record_names(self.board, "dolt")
                (self.board / wrong).unlink()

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
            code = submit.main(["--ssh-cidr", CIDR, *argv])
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
                self.assertEqual(plan["engine"]["ref"], "refs/heads/main")
                self.assertRegex(plan["engine"]["sha"], r"\A[0-9a-f]{40}\Z")
                self.assertEqual(plan["hardware"], {**hardware, "volume_type": "gp3", "region": "us-east-1",
                                                    "machine": f"aws-{phase}-{hardware['instance_type']}-us-east-1"})
                self.assertEqual(plan["deadline_min"], deadline)
                self.assertEqual(plan["aws"], {"account_id": "920736616554", "daplab_project": "db-forking",
                                               "owner": "ik2619", "ssh_cidr": CIDR})
                bucket = "s3://db-forking-ik2619-branchbench-results-920736616554-us-east-1"
                self.assertEqual(plan["records"], f"{bucket}/runs/manual/<batch>/<system>/<system>/{{macro,verbs}}/<YYYYMMDD>/<record>.json")
                self.assertEqual(plan["marker"], f"{bucket}/completed/manual/<batch>/<system>.json")
                self.assertEqual([worker["system"] for worker in plan["workers"]],
                                 ["chronos", "dolt", "dolt_mysql", "file_copy", "matrixone", "seekdb"])
                workload = "--phase alpha --lane micro --smoke" if phase == "alpha" else "--phase prod --lane all"
                for worker in plan["workers"]:
                    self.assertEqual(worker["measure"], f"uv run --frozen python scripts/ci/measure.py --system {worker['system']} "
                                     f"{workload} --output /home/ubuntu/board --machine {plan['hardware']['machine']}")
                self.assertEqual(plan["worker_script"]["chronos"][-1].split("uv run", 1)[1], plan["workers"][0]["measure"][len("uv run"):])
                self.assertNotIn("AWS_", out)

    def test_a_request_that_cannot_run_is_refused_before_any_aws_call(self) -> None:
        cases = (
            (("alpha", "--systems", "dolt,neon"), None, "neon is not a self-hosted system"),
            (("alpha", "--systems", "notes"), None, "notes is not a system package with a connector"),
            (("alpha", "--systems", "ik_missing"), None, "ik_missing is not a system package with a connector"),
            (("alpha",), self.engine_without_smoke, "does not know --smoke"),
            (("prod", "--ssh-cidr", "0.0.0.0/0"), None, "must be one IPv4 address as /32"),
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
        self.assertEqual([path.name for path in scratch.rglob("connector.py")], [], "no file of the commit is on disk")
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
            self.assertNotIn("AWS_SECRET_ACCESS_KEY", os.environ, "the controller's own environment never holds the keys")
        self.assertEqual(sum("export-credentials" in command for command, _ in calls), 1)
        self.assertEqual(calls[0][0], ["aws", "configure", "export-credentials", "--profile", "daplab", "--format", "process"])
        for command, options in calls[1:]:
            self.assertEqual(command, ["aws", "--region", "us-east-1", "sts", "get-caller-identity", "--output", "json"])
            self.assertEqual(options["env"]["AWS_ACCESS_KEY_ID"], "AKIAEXAMPLEKEYID")
            self.assertEqual(options["env"]["AWS_SECRET_ACCESS_KEY"], "example-secret-value")
            self.assertNotIn("AWS_PROFILE", options["env"])
            self.assertNotIn("AWS_SESSION_TOKEN", options["env"], "a stale token must not join long-term keys")
            self.assertTrue(options["start_new_session"])

    def test_keys_that_cannot_last_the_batch_and_a_failed_lookup_stop_before_a_launch(self) -> None:
        runner, _ = self.cli({**self.KEYS, "SessionToken": "token", "Expiration": "2026-01-01T00:00:00Z"})
        with self.assertRaisesRegex(submit.SubmitError, "expire at 2026-01-01"):
            submit.aws_cli("daplab", 400, runner=runner)
        runner, _ = self.cli({**self.KEYS, "SessionToken": "token", "Expiration": "2999-01-01T00:00:00+00:00"})
        aws = submit.aws_cli("daplab", 400, runner=runner)
        self.assertEqual(aws.runner.keywords["env"]["AWS_SESSION_TOKEN"], "token")
        for exported, code in ((self.KEYS, 1), ({"Version": 1}, 0)):
            runner, _ = self.cli(exported, code)
            with self.assertRaises(submit.SubmitError) as refused:
                submit.aws_cli("daplab", 400, runner=runner)
            self.assertNotIn("example-secret-value", str(refused.exception))


class WorkerScript(unittest.TestCase):
    def plan(self, phase: str) -> submit.Plan:
        identity = aws_runner.DaplabIdentity(PROJECT, OWNER, ACCOUNT)
        return submit.Plan(phase, submit.ENGINE_URL, "a" * 40, {"file_copy": meta("file_copy")}, identity, BUCKET, CIDR)

    def test_the_script_is_valid_bash_and_mounts_the_data_volume_before_it_measures(self) -> None:
        for phase in submit.PHASES:
            with self.subTest(phase):
                script = submit.worker_script(self.plan(phase), "file_copy")
                self.assertEqual(subprocess.run(["bash", "-n"], input=script, text=True, capture_output=True).stderr, "")
                lines = script.splitlines()
                self.assertEqual(lines[0], "set -euxo pipefail")
                mounted = lines.index('sudo -n mount -o noatime "$data_dev" "$data_dir"')
                verified = lines.index('test "$(findmnt -n -o TARGET --target "$data_dir")" = "$data_dir"')
                self.assertLess(mounted, verified)
                self.assertEqual(verified + 4, len(lines) - 1, "the measurement follows the last check and ends the script")
                self.assertTrue(lines[-1].startswith('PGSQL_DATA_DIR="$data_dir" timeout --signal=TERM --kill-after=10m '))
                self.assertIn('test "$(lsblk -dn -o TYPE "$data_dev")" = disk', lines)

    def test_the_script_relies_on_what_the_worker_bootstrap_provides(self) -> None:
        bootstrap = aws_runner.bootstrap_user_data()
        self.assertIn(f'mkfs.xfs -f -m crc=1,reflink=1 "$NVME_DEV"\n  mount -o noatime "$NVME_DEV" {submit.BOOT_MOUNT}\n', bootstrap)
        self.assertIn(f"chown -R ubuntu:ubuntu {submit.BOOT_MOUNT}\n", bootstrap)
        self.assertTrue(bootstrap.rstrip().endswith(f"touch {submit.READY_FILE}"), "the ready file is the last step")
        self.assertIn("ca-certificates curl git", bootstrap)
        self.assertIn("astral.sh/uv/install.sh", bootstrap)


if __name__ == "__main__":
    unittest.main()
