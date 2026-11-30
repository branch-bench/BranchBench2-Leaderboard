"""Collapsible DAPLab AWS worker provisioner, runner, site deployer, and teardown CLI.

From the repository root:
    ./leaderboard/aws_runner.sh run --daplab-project <project> --owner <uni> --daplab-account-id <account> --preset mini
    ./leaderboard/aws_runner.sh status --daplab-project <project> --owner <uni> --daplab-account-id <account>
    ./leaderboard/aws_runner.sh collapse --daplab-project <project> --owner <uni> --daplab-account-id <account>

Every AWS resource created for a worker stack is tagged with:
    project=<registered DAPLab project tag>
    billing-tag1=<owner UNI>
    Project=BranchBenchLeaderboard
    Phase=<alpha|prod>
    Stack=<stack>   (default: branchbench-aws)
and recorded in leaderboard/.runs/aws_state.json (or aws_<stack>.json).

Running `collapse` (or `down` / `destroy`) deletes resources only after their AWS tags
prove ownership. It removes the local state only after every owned resource is gone.
Unverified or wrong-region resources keep the state and produce a partial result.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import nullcontext
import datetime as dt
from dataclasses import dataclass
import ipaddress
import json
import math
import mimetypes
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import urllib.request
from pathlib import Path
from typing import Any, Callable

from leaderboard import aws_worker, runtime, site
from leaderboard.connector import system_catalog
from leaderboard.validate_macro import RUN_PHASES
from leaderboard.validation import BOARD, MACHINE_RE

ROOT = BOARD.parent
RUNS = BOARD / ".runs"
DEFAULT_STACK = "branchbench-aws"
DEFAULT_PHASE = "alpha"
DEFAULT_REGION = "us-east-1"
DEFAULT_INSTANCE_TYPE = "t3a.xlarge"
DEFAULT_ROOT_GB = 64
DEFAULT_DATA_GB = 500
WORKER_READY_FILE = "/var/lib/branchbench-worker-ready"
STACK_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,46}$")
INSTANCE_TYPE_RE = re.compile(r"^[a-z][a-z0-9-]*\.[a-z0-9]+$")
TAG_VALUE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
AWS_ACCOUNT_RE = re.compile(r"^[0-9]{12}$")
BUCKET_RE = re.compile(r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")
SSM_UBUNTU_2404_AMD64 = (
    "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
)


class AwsError(RuntimeError):
    """Actionable error during AWS worker lifecycle operations."""


class PullFailedError(AwsError):
    """Result pull failed; the worker and state were retained for recovery."""


@dataclass(frozen=True)
class DaplabIdentity:
    """DAPLab account and billing identity required for every AWS operation."""

    project: str
    owner: str
    account_id: str

    def __post_init__(self) -> None:
        for option, value in (("--daplab-project", self.project), ("--owner", self.owner)):
            if not isinstance(value, str) or not TAG_VALUE_RE.fullmatch(value):
                raise AwsError(
                    f"invalid {option} {value!r}: must match {TAG_VALUE_RE.pattern}"
                )
        if not isinstance(self.account_id, str) or not AWS_ACCOUNT_RE.fullmatch(
            self.account_id
        ):
            raise AwsError(
                "invalid --daplab-account-id: expected the 12-digit shared AWS account ID"
            )

    @property
    def name_prefix(self) -> str:
        return f"{_name_component(self.project)}-{_name_component(self.owner)}"

    def resource_name(self, purpose: str) -> str:
        return f"{self.name_prefix}-{_name_component(purpose)}"


def _name_component(value: str) -> str:
    return re.sub(r"[^a-z0-9-]+", "-", value.lower()).strip("-")


def validate_phase(phase: str) -> str:
    if phase not in RUN_PHASES:
        raise AwsError(f"invalid --phase {phase!r}: must be one of {', '.join(RUN_PHASES)}")
    return phase


def validate_stack(stack: str) -> str:
    if not isinstance(stack, str) or not STACK_RE.fullmatch(stack):
        raise AwsError(
            f"invalid --stack {stack!r}: must match {STACK_RE.pattern} (lowercase letters, digits, hyphens)"
        )
    return stack


def validate_instance_type(instance_type: str) -> str:
    value = instance_type.strip() or DEFAULT_INSTANCE_TYPE
    if not INSTANCE_TYPE_RE.fullmatch(value):
        raise AwsError(
            f"invalid --instance-type {instance_type!r}: expected an EC2 type such as 'c8i.4xlarge' or 't3a.xlarge'"
        )
    return value


def validate_data_gb(data_gb: int) -> int:
    if isinstance(data_gb, bool) or not isinstance(data_gb, int) or (data_gb != 0 and data_gb < 64):
        raise AwsError(f"--data-gb must be 0 or at least 64 GiB, got {data_gb!r}")
    return data_gb


def resolve_target_systems(systems: str, client_location: str = "", engine_commit: str = "") -> list[str]:
    """Return ordered, deduplicated system keys targeted by a run."""
    catalog = system_catalog()
    if systems.strip():
        tokens = list(dict.fromkeys(systems.replace(",", " ").split()))
        unknown = [name for name in tokens if name not in catalog]
        if unknown and not engine_commit:
            raise AwsError(f"unknown system(s): {', '.join(sorted(unknown))}")
        return tokens
    return sorted(
        name for name, meta in catalog.items()
        if meta.get("hosted") != "yes" or client_location.strip()
    )


def parallel_worker_stack(stack: str, system: str) -> str:
    """Build a valid isolated child stack name for one database worker."""
    validate_stack(stack)
    slug = _name_component(system)
    if not slug:
        raise AwsError(f"invalid system name for stack derivation: {system!r}")
    max_len = 47
    max_prefix = max_len - len(slug) - 1
    if max_prefix < 1:
        raise AwsError(f"system name {system!r} is too long to form a valid stack name")
    prefix = stack[:max_prefix].rstrip("-")
    if not prefix:
        prefix = stack[0]
    return validate_stack(f"{prefix}-{slug}")


def default_machine_label(instance_type: str, region: str, phase: str = DEFAULT_PHASE) -> str:
    resolved_phase = validate_phase(phase)
    slug = re.sub(r"[^a-zA-Z0-9._-]+", "-", f"aws-{resolved_phase}-{instance_type}-{region}").strip("-")
    return slug[:64]


def resource_tags(
    stack: str,
    identity: DaplabIdentity,
    name: str,
    phase: str = DEFAULT_PHASE,
) -> list[dict[str, str]]:
    resolved_phase = validate_phase(phase)
    return [
        {"Key": "project", "Value": identity.project},
        {"Key": "billing-tag1", "Value": identity.owner},
        {"Key": "Project", "Value": "BranchBenchLeaderboard"},
        {"Key": "Phase", "Value": resolved_phase},
        {"Key": "Stack", "Value": stack},
        {"Key": "Name", "Value": name},
    ]


def tag_spec(
    resource_type: str,
    stack: str,
    identity: DaplabIdentity,
    name: str,
    phase: str = DEFAULT_PHASE,
) -> str:
    tags = [
        f"{{Key={tag['Key']},Value={tag['Value']}}}"
        for tag in resource_tags(stack, identity, name, phase=phase)
    ]
    return f"ResourceType={resource_type},Tags=[{','.join(tags)}]"


def ownership_filters(
    stack: str,
    identity: DaplabIdentity,
    phase: str = DEFAULT_PHASE,
) -> list[str]:
    resolved_phase = validate_phase(phase)
    return [
        "Name=tag:Project,Values=BranchBenchLeaderboard",
        f"Name=tag:Phase,Values={resolved_phase}",
        f"Name=tag:Stack,Values={stack}",
        f"Name=tag:project,Values={identity.project}",
        f"Name=tag:billing-tag1,Values={identity.owner}",
    ]


def has_ownership_tags(
    tags: list[dict[str, Any]],
    stack: str,
    identity: DaplabIdentity,
    phase: str = DEFAULT_PHASE,
) -> bool:
    resolved_phase = validate_phase(phase)
    values = {
        str(item.get("Key") or ""): str(item.get("Value") or "")
        for item in tags
        if isinstance(item, dict)
    }
    return (
        values.get("Project") == "BranchBenchLeaderboard"
        and values.get("Phase") == resolved_phase
        and values.get("Stack") == stack
        and values.get("project") == identity.project
        and values.get("billing-tag1") == identity.owner
    )


def verify_state_identity(state: dict[str, Any], identity: DaplabIdentity) -> None:
    if not state:
        return
    if (
        state.get("daplab_project") != identity.project
        or state.get("billing_tag1") != identity.owner
        or str(state.get("account_id") or "") != identity.account_id
    ):
        raise AwsError(
            "local AWS state does not match the DAPLab account, project, and owner; "
            "refusing to inspect or modify its AWS resources"
        )


def verify_state_target(
    state: dict[str, Any],
    *,
    region: str,
    phase: str | None = None,
) -> None:
    if not state:
        return
    if state.get("region") != region:
        raise AwsError(
            f"local AWS state belongs to AWS region {state.get('region')!r}, "
            f"not {region!r}"
        )
    recorded_phase = state.get("phase")
    if phase is not None and recorded_phase and recorded_phase != phase:
        raise AwsError(
            f"local AWS state belongs to phase {recorded_phase!r}, not {phase!r}"
        )


def verify_region(aws: "AwsCli") -> None:
    if aws.region != DEFAULT_REGION:
        raise AwsError(
            f"DAPLab AWS is locked to {DEFAULT_REGION}; got {aws.region!r}"
        )


def state_file_path(runs_dir: Path = RUNS, stack: str = DEFAULT_STACK) -> Path:
    validate_stack(stack)
    if stack == DEFAULT_STACK:
        return runs_dir / "aws_state.json"
    return runs_dir / f"aws_{stack}.json"


def key_file_path(runs_dir: Path = RUNS, stack: str = DEFAULT_STACK) -> Path:
    validate_stack(stack)
    return runs_dir / f"{stack}.pem"


def load_state(runs_dir: Path = RUNS, stack: str = DEFAULT_STACK) -> dict[str, Any]:
    path = state_file_path(runs_dir, stack)
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise AwsError(f"cannot read state file {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise AwsError(f"state file {path} must contain a JSON object")
    return data


def save_state(state: dict[str, Any], runs_dir: Path = RUNS, stack: str = DEFAULT_STACK) -> Path:
    runs_dir.mkdir(parents=True, exist_ok=True)
    path = state_file_path(runs_dir, stack)
    tmp = path.with_suffix(".json.tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(state, fh, indent=2, sort_keys=True)
        fh.write("\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)
    return path


def detect_caller_cidr(
    explicit_cidr: str = "",
    http_getter: Callable[[str], str] | None = None,
) -> str:
    if explicit_cidr.strip():
        try:
            net = ipaddress.ip_network(explicit_cidr.strip(), strict=False)
        except ValueError as exc:
            raise AwsError(f"invalid --ssh-cidr {explicit_cidr!r}: {exc}") from exc
        if net.version != 4:
            raise AwsError(f"--ssh-cidr must be an IPv4 CIDR, got {explicit_cidr!r}")
        return str(net)
    getter = http_getter or _default_http_get
    try:
        raw_ip = getter("https://checkip.amazonaws.com").strip()
        addr = ipaddress.ip_address(raw_ip)
        if addr.version != 4:
            raise ValueError("expected IPv4 address")
        return f"{addr}/32"
    except Exception as exc:
        raise AwsError(
            f"could not auto-detect caller public IPv4 ({exc}); pass --ssh-cidr <IP>/32 explicitly"
        ) from exc


def _default_http_get(url: str) -> str:
    with urllib.request.urlopen(url, timeout=10) as resp:
        return resp.read().decode("utf-8", errors="replace")


def bootstrap_user_data() -> str:
    """Cloud-init script for a database-agnostic Ubuntu 24.04 x86_64 worker VM."""
    return """#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

cat >/etc/sudoers.d/branchbench-shutdown <<'EOF'
ubuntu ALL=(root) NOPASSWD: /sbin/shutdown, /usr/sbin/shutdown
EOF
chmod 0440 /etc/sudoers.d/branchbench-shutdown

# Arm dead-man auto-poweroff timer (13 hours) before network/package operations
/sbin/shutdown -P +780 >/dev/null 2>&1

systemctl disable --now unattended-upgrades apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true

apt-get update -y
apt-get install -y --no-install-recommends \\
  ca-certificates curl git jq rsync build-essential pkg-config gnupg lsb-release \\
  xfsprogs nvme-cli docker.io postgresql-client

usermod -aG docker ubuntu || true
systemctl enable --now docker

mkdir -p /mnt/nvme
ROOT_DISK="$(lsblk -no PKNAME "$(findmnt -n -o SOURCE /)" 2>/dev/null | head -n1 || true)"
NVME_DEV=""
for dev in $(lsblk -dn -o NAME,TYPE | awk '$2=="disk"{print $1}'); do
  if [ "$dev" != "$ROOT_DISK" ] && ! mountpoint -q "/dev/$dev" && [ -z "$(lsblk -no MOUNTPOINT "/dev/$dev" | tr -d '[:space:]')" ]; then
    NVME_DEV="/dev/$dev"
    break
  fi
done

if [ -n "$NVME_DEV" ]; then
  mkfs.xfs -f -m crc=1,reflink=1 "$NVME_DEV"
  mount -o noatime "$NVME_DEV" /mnt/nvme
else
  # Fallback when no dedicated data volume or local NVMe disk is attached: loopback XFS with reflink=1
  fallocate -l 40G /var/lib/branchbench-xfs.img
  mkfs.xfs -f -m crc=1,reflink=1 /var/lib/branchbench-xfs.img
  mount -o loop,noatime /var/lib/branchbench-xfs.img /mnt/nvme
fi
chown -R ubuntu:ubuntu /mnt/nvme

su - ubuntu -c 'set -euo pipefail; curl -LsSf https://astral.sh/uv/install.sh | sh; "$HOME/.local/bin/uv" --version'
touch /var/lib/branchbench-worker-ready
"""


class AwsCli:
    """Thin wrapper around the `aws` CLI with region and dry-run handling."""

    def __init__(
        self,
        region: str = DEFAULT_REGION,
        profile: str = "",
        dry_run: bool = False,
        runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
    ) -> None:
        self.region = region
        self.profile = profile
        self.dry_run = dry_run
        self.runner = runner

    def base_cmd(self, include_region: bool = True) -> list[str]:
        if shutil.which("aws") is None and self.runner is subprocess.run:
            raise AwsError("AWS CLI ('aws') is not installed or not on PATH")
        cmd = ["aws"]
        if include_region and self.region:
            cmd.extend(["--region", self.region])
        if self.profile:
            cmd.extend(["--profile", self.profile])
        return cmd

    def call_json(self, args: list[str], *, include_region: bool = True) -> Any:
        cmd = [*self.base_cmd(include_region=include_region), *args, "--output", "json"]
        res = self.runner(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            detail = (res.stderr or res.stdout or "").strip()
            raise AwsError(f"aws {' '.join(args[:2])} failed: {detail or f'exit {res.returncode}'}")
        out = (res.stdout or "").strip()
        return json.loads(out) if out else {}

    def call_text(self, args: list[str], *, include_region: bool = True, check: bool = True) -> subprocess.CompletedProcess:
        cmd = [*self.base_cmd(include_region=include_region), *args, "--output", "text"]
        res = self.runner(cmd, capture_output=True, text=True)
        if check and res.returncode != 0:
            detail = (res.stderr or res.stdout or "").strip()
            raise AwsError(f"aws {' '.join(args[:2])} failed: {detail or f'exit {res.returncode}'}")
        return res


def caller_identity(aws: AwsCli) -> dict[str, str]:
    data = aws.call_json(["sts", "get-caller-identity"], include_region=False)
    account = str(data.get("Account") or "").strip()
    arn = str(data.get("Arn") or "").strip()
    if not account:
        raise AwsError("aws sts get-caller-identity returned no Account ID")
    return {"account_id": account, "arn": arn}


def verify_caller_owner(caller: dict[str, str], identity: DaplabIdentity) -> None:
    if caller.get("account_id") != identity.account_id:
        raise AwsError(
            "AWS caller account does not match --daplab-account-id "
            f"({identity.account_id})"
        )
    arn = caller.get("arn", "")
    if ":user/" not in arn or arn.rsplit("/", 1)[-1] != identity.owner:
        raise AwsError(
            f"AWS caller must be the IAM user named by --owner ({identity.owner!r})"
        )


def require_caller_owner(aws: AwsCli, identity: DaplabIdentity) -> dict[str, str]:
    caller = caller_identity(aws)
    verify_caller_owner(caller, identity)
    return caller


def resolve_ubuntu_ami(aws: AwsCli, explicit_ami: str = "") -> str:
    if explicit_ami.strip():
        return explicit_ami.strip()
    res = aws.call_text(
        ["ssm", "get-parameter", "--name", SSM_UBUNTU_2404_AMD64, "--query", "Parameter.Value"],
        check=False,
    )
    ami = (res.stdout or "").strip()
    if res.returncode == 0 and ami.startswith("ami-"):
        return ami
    images = aws.call_json(
        [
            "ec2",
            "describe-images",
            "--owners",
            "099720109477",
            "--filters",
            "Name=name,Values=ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-amd64-server-*",
            "Name=state,Values=available",
        ]
    )
    candidates = sorted(
        images.get("Images") or [],
        key=lambda img: str(img.get("CreationDate") or ""),
        reverse=True,
    )
    if not candidates or not candidates[0].get("ImageId"):
        raise AwsError(f"could not find an Ubuntu 24.04 amd64 AMI in {aws.region}; pass --ami-id explicitly")
    return str(candidates[0]["ImageId"])


def default_bucket_name(
    stack: str,
    account_id: str,
    region: str,
    identity: DaplabIdentity,
) -> str:
    suffix = f"-site-{account_id}-{region.lower()}"
    available = 63 - len(identity.name_prefix) - len(suffix) - 1
    purpose = _name_component(stack)[:available].rstrip("-") if available > 0 else ""
    if not purpose:
        raise AwsError("DAPLab project and owner are too long for a compliant S3 bucket name")
    return f"{identity.name_prefix}-{purpose}{suffix}"


def discover_stack_resources(
    aws: AwsCli,
    stack: str,
    state: dict[str, Any],
    identity: DaplabIdentity,
    phase: str = DEFAULT_PHASE,
) -> dict[str, Any]:
    """Find this DAPLab owner's AWS stack resources and merge them with local state."""
    validate_stack(stack)
    phase = validate_phase(phase)
    verify_state_identity(state, identity)
    tag_filters = ownership_filters(stack, identity, phase=phase)

    inst_resp = aws.call_json(["ec2", "describe-instances", "--filters", *tag_filters])
    instances: list[dict[str, Any]] = []
    for resv in inst_resp.get("Reservations") or []:
        for inst in resv.get("Instances") or []:
            iid = str(inst.get("InstanceId") or "")
            st = str((inst.get("State") or {}).get("Name") or "")
            if iid and st != "terminated":
                instances.append(
                    {
                        "instance_id": iid,
                        "state": st,
                        "instance_type": str(inst.get("InstanceType") or ""),
                        "public_ip": str(inst.get("PublicIpAddress") or ""),
                    }
                )
    vol_resp = aws.call_json(["ec2", "describe-volumes", "--filters", *tag_filters])
    volumes = [
        {
            "volume_id": str(v.get("VolumeId") or ""),
            "state": str(v.get("State") or ""),
        }
        for v in (vol_resp.get("Volumes") or [])
        if v.get("VolumeId")
    ]

    sg_resp = aws.call_json(["ec2", "describe-security-groups", "--filters", *tag_filters])
    sgs = [str(g.get("GroupId") or "") for g in (sg_resp.get("SecurityGroups") or []) if g.get("GroupId")]

    kp_resp = aws.call_json(["ec2", "describe-key-pairs", "--filters", *tag_filters])
    keys = [str(k.get("KeyName") or "") for k in (kp_resp.get("KeyPairs") or []) if k.get("KeyName")]

    unverified_resources: list[dict[str, str]] = []
    state_instance_id = str(state.get("instance_id") or "")
    if state_instance_id and not any(
        item["instance_id"] == state_instance_id for item in instances
    ):
        response = aws.call_json(
            [
                "ec2",
                "describe-instances",
                "--filters",
                f"Name=instance-id,Values={state_instance_id}",
            ]
        )
        matches = [
            item
            for reservation in (response.get("Reservations") or [])
            for item in (reservation.get("Instances") or [])
            if str(item.get("InstanceId") or "") == state_instance_id
            and str((item.get("State") or {}).get("Name") or "") != "terminated"
        ]
        if matches:
            if has_ownership_tags(matches[0].get("Tags") or [], stack, identity, phase=phase):
                instance = matches[0]
                instances.append(
                    {
                        "instance_id": state_instance_id,
                        "state": str((instance.get("State") or {}).get("Name") or ""),
                        "instance_type": str(instance.get("InstanceType") or ""),
                        "public_ip": str(instance.get("PublicIpAddress") or ""),
                    }
                )
            else:
                unverified_resources.append(
                    {"type": "instance", "id": state_instance_id}
                )

    state_sg_id = str(state.get("security_group_id") or "")
    if state_sg_id and state_sg_id not in sgs:
        response = aws.call_json(
            [
                "ec2",
                "describe-security-groups",
                "--filters",
                f"Name=group-id,Values={state_sg_id}",
            ]
        )
        matches = [
            item
            for item in (response.get("SecurityGroups") or [])
            if str(item.get("GroupId") or "") == state_sg_id
        ]
        if matches:
            if has_ownership_tags(matches[0].get("Tags") or [], stack, identity, phase=phase):
                sgs.append(state_sg_id)
            else:
                unverified_resources.append(
                    {"type": "security_group", "id": state_sg_id}
                )

    state_key_name = str(state.get("key_name") or "")
    if state_key_name and state_key_name not in keys:
        response = aws.call_json(
            [
                "ec2",
                "describe-key-pairs",
                "--filters",
                f"Name=key-name,Values={state_key_name}",
            ]
        )
        matches = [
            item
            for item in (response.get("KeyPairs") or [])
            if str(item.get("KeyName") or "") == state_key_name
        ]
        if matches:
            if has_ownership_tags(matches[0].get("Tags") or [], stack, identity, phase=phase):
                keys.append(state_key_name)
            else:
                unverified_resources.append(
                    {"type": "key_pair", "id": state_key_name}
                )

    buckets: list[str] = []
    unverified_buckets: list[str] = []
    wrong_region_buckets: list[dict[str, str]] = []
    bucket_discovery_error = ""
    state_bucket = str(state.get("bucket") or "")
    if state_bucket:
        try:
            if (
                _classify_head_bucket(aws, state_bucket, identity.account_id)
                == "exists"
            ):
                ownership, bucket_region = _inspect_bucket_ownership(
                    aws,
                    stack,
                    state_bucket,
                    identity,
                    phase=phase,
                )
                if ownership == "owned":
                    buckets.append(state_bucket)
                elif ownership == "wrong-region":
                    wrong_region_buckets.append(
                        {"bucket": state_bucket, "region": bucket_region}
                    )
                else:
                    unverified_buckets.append(state_bucket)
        except AwsError:
            unverified_buckets.append(state_bucket)
    try:
        prefix = f"{identity.name_prefix}-"
        b_resp = aws.call_json(["s3api", "list-buckets", "--prefix", prefix])
        for b_item in b_resp.get("Buckets") or []:
            b_name = str((b_item or {}).get("Name") or "")
            if (
                not b_name.startswith(prefix)
                or b_name in buckets
                or b_name in unverified_buckets
                or any(
                    item["bucket"] == b_name for item in wrong_region_buckets
                )
            ):
                continue
            ownership, bucket_region = _inspect_bucket_ownership(
                aws,
                stack,
                b_name,
                identity,
                phase=phase,
            )
            if ownership == "owned":
                buckets.append(b_name)
            elif ownership == "wrong-region":
                wrong_region_buckets.append(
                    {"bucket": b_name, "region": bucket_region}
                )
            elif ownership == "unknown":
                unverified_buckets.append(b_name)
    except AwsError as exc:
        bucket_discovery_error = str(exc)
    bucket = buckets[0] if buckets else ""
    return {
        "stack": stack,
        "region": aws.region,
        "daplab_project": identity.project,
        "billing_tag1": identity.owner,
        "account_id": identity.account_id,
        "instances": instances,
        "volumes": volumes,
        "security_groups": sgs,
        "key_pairs": keys,
        "unverified_resources": unverified_resources,
        "bucket": bucket,
        "buckets": buckets,
        "unverified_buckets": unverified_buckets,
        "wrong_region_buckets": wrong_region_buckets,
        "bucket_discovery_error": bucket_discovery_error,
    }


def running_owned_instance(
    aws: AwsCli,
    stack: str,
    state: dict[str, Any],
    identity: DaplabIdentity,
    phase: str = DEFAULT_PHASE,
) -> dict[str, str]:
    instance_id = str(state.get("instance_id") or "")
    if not instance_id:
        raise AwsError(f"no AWS instance ID in state for stack {stack!r}; run 'up' first")
    response = aws.call_json(
        [
            "ec2",
            "describe-instances",
            "--filters",
            f"Name=instance-id,Values={instance_id}",
            *ownership_filters(stack, identity, phase=phase),
        ]
    )
    instances = [
        instance
        for reservation in (response.get("Reservations") or [])
        for instance in (reservation.get("Instances") or [])
        if str(instance.get("InstanceId") or "") == instance_id
    ]
    if len(instances) != 1:
        raise AwsError(
            f"recorded instance {instance_id!r} is not owned by this DAPLab stack"
        )
    instance = instances[0]
    instance_state = str((instance.get("State") or {}).get("Name") or "")
    public_ip = str(instance.get("PublicIpAddress") or "")
    if instance_state != "running" or not public_ip:
        raise AwsError(
            f"owned instance {instance_id} is not ready: state={instance_state!r}, "
            f"public_ip={public_ip or '(none)'}"
        )
    return {"instance_id": instance_id, "public_ip": public_ip}


def ensure_key_pair(
    aws: AwsCli,
    stack: str,
    identity: DaplabIdentity,
    runs_dir: Path,
    phase: str = DEFAULT_PHASE,
) -> tuple[str, Path]:
    key_name = identity.resource_name(f"{stack}-key")
    pem_path = key_file_path(runs_dir, stack)
    runs_dir.mkdir(parents=True, exist_ok=True)
    existing = aws.call_json(
        [
            "ec2",
            "describe-key-pairs",
            "--filters",
            f"Name=key-name,Values={key_name}",
            *ownership_filters(stack, identity, phase=phase),
        ]
    ).get("KeyPairs") or []
    if existing and pem_path.is_file():
        return key_name, pem_path
    if existing and not pem_path.is_file():
        aws.call_text(["ec2", "delete-key-pair", "--key-name", key_name], check=False)
    created = aws.call_json(
        [
            "ec2",
            "create-key-pair",
            "--key-name",
            key_name,
            "--key-type",
            "ed25519",
            "--tag-specifications",
            tag_spec("key-pair", stack, identity, key_name, phase=phase),
        ]
    )
    material = str(created.get("KeyMaterial") or "")
    if not material:
        raise AwsError(f"ec2 create-key-pair for {key_name} returned no KeyMaterial")
    fd = os.open(str(pem_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(material)
        if not material.endswith("\n"):
            fh.write("\n")
        fh.flush()
        os.fsync(fh.fileno())
    return key_name, pem_path


def ensure_security_group(
    aws: AwsCli,
    stack: str,
    identity: DaplabIdentity,
    ssh_cidr: str,
    vpc_id: str = "",
    phase: str = DEFAULT_PHASE,
) -> str:
    sg_name = identity.resource_name(f"{stack}-sg")
    filters = [f"Name=group-name,Values={sg_name}", *ownership_filters(stack, identity, phase=phase)]
    if vpc_id:
        filters.append(f"Name=vpc-id,Values={vpc_id}")
    existing = aws.call_json(["ec2", "describe-security-groups", "--filters", *filters]).get("SecurityGroups") or []
    if existing:
        sg_id = str(existing[0]["GroupId"])
    else:
        create_args = [
            "ec2",
            "create-security-group",
            "--group-name",
            sg_name,
            "--description",
            f"BranchBench AWS worker ({stack})",
            "--tag-specifications",
            tag_spec("security-group", stack, identity, sg_name, phase=phase),
        ]
        if vpc_id:
            create_args.extend(["--vpc-id", vpc_id])
        created = aws.call_json(create_args)
        sg_id = str(created.get("GroupId") or "")
        if not sg_id:
            raise AwsError("ec2 create-security-group returned no GroupId")
    ingress = aws.call_text(
        [
            "ec2",
            "authorize-security-group-ingress",
            "--group-id",
            sg_id,
            "--protocol",
            "tcp",
            "--port",
            "22",
            "--cidr",
            ssh_cidr,
            "--tag-specifications",
            tag_spec(
                "security-group-rule",
                stack,
                identity,
                identity.resource_name(f"{stack}-ssh-ingress"),
                phase=phase,
            ),
        ],
        check=False,
    )
    ingress_error = (ingress.stderr or ingress.stdout or "").strip()
    if ingress.returncode != 0 and "InvalidPermission.Duplicate" not in ingress_error:
        raise AwsError(
            "ec2 authorize-security-group-ingress failed: "
            f"{ingress_error or f'exit {ingress.returncode}'}"
        )
    rules = aws.call_json(
        [
            "ec2",
            "describe-security-group-rules",
            "--filters",
            f"Name=group-id,Values={sg_id}",
        ]
    ).get("SecurityGroupRules") or []
    if not rules:
        raise AwsError(f"security group {sg_id} has no rules to tag")
    kept_rules: list[dict[str, Any]] = []
    for rule in rules:
        rule_id = str(rule.get("SecurityGroupRuleId") or "")
        if not rule_id:
            raise AwsError(f"security group {sg_id} returned a rule without an ID")
        desired_ingress = (
            not rule.get("IsEgress")
            and str(rule.get("IpProtocol") or "") == "tcp"
            and rule.get("FromPort") == 22
            and rule.get("ToPort") == 22
            and str(rule.get("CidrIpv4") or "") == ssh_cidr
        )
        if not rule.get("IsEgress") and not desired_ingress:
            aws.call_text(
                [
                    "ec2",
                    "revoke-security-group-ingress",
                    "--group-id",
                    sg_id,
                    "--security-group-rule-ids",
                    rule_id,
                ]
            )
            continue
        kept_rules.append(rule)
    if not any(not rule.get("IsEgress") for rule in kept_rules):
        raise AwsError(
            f"security group {sg_id} does not contain the requested SSH rule {ssh_cidr}"
        )
    for rule in kept_rules:
        rule_id = str(rule["SecurityGroupRuleId"])
        purpose = "egress" if rule.get("IsEgress") else "ingress"
        tags = [
            f"Key={tag['Key']},Value={tag['Value']}"
            for tag in resource_tags(
                stack,
                identity,
                identity.resource_name(f"{stack}-{purpose}"),
                phase=phase,
            )
        ]
        aws.call_text(
            ["ec2", "create-tags", "--resources", rule_id, "--tags", *tags]
        )
    return sg_id


def _classify_head_bucket(
    aws: AwsCli,
    bucket: str,
    expected_owner: str,
) -> str:
    """Return 'exists' if head-bucket succeeds, 'missing' on explicit 404/NoSuchBucket, or raise AwsError."""
    head = aws.call_text(
        [
            "s3api",
            "head-bucket",
            "--bucket",
            bucket,
            "--expected-bucket-owner",
            expected_owner,
        ],
        check=False,
    )
    if head.returncode == 0:
        return "exists"
    detail = (head.stderr or head.stdout or "").strip()
    low = detail.lower()
    if (
        head.returncode != 255
        and detail
        and "could not connect" not in low
        and "unable to locate credentials" not in low
        and re.search(r"\((?:404|nosuchbucket)\)|\bhttp\s+status\s+code:\s*404\b|\bnot\s+found\b", low)
    ):
        return "missing"
    raise AwsError(f"aws s3api head-bucket failed for {bucket!r}: {detail or f'exit {head.returncode}'}")


def _bucket_region(aws: AwsCli, bucket: str, expected_owner: str) -> str:
    location = aws.call_json(
        [
            "s3api",
            "get-bucket-location",
            "--bucket",
            bucket,
            "--expected-bucket-owner",
            expected_owner,
        ]
    ).get("LocationConstraint")
    if not location:
        return "us-east-1"
    return "eu-west-1" if location == "EU" else str(location)


def _inspect_bucket_ownership(
    aws: AwsCli,
    stack: str,
    bucket: str,
    identity: DaplabIdentity,
    phase: str = DEFAULT_PHASE,
) -> tuple[str, str]:
    """Return ownership status and physical bucket region."""
    bucket_region = ""
    try:
        bucket_region = _bucket_region(aws, bucket, identity.account_id)
        tag_aws = aws
        if bucket_region != aws.region:
            tag_aws = AwsCli(
                region=bucket_region,
                profile=aws.profile,
                runner=aws.runner,
            )
        tag_resp = tag_aws.call_json(
            [
                "s3api",
                "get-bucket-tagging",
                "--bucket",
                bucket,
                "--expected-bucket-owner",
                identity.account_id,
            ]
        )
    except AwsError as exc:
        low = str(exc).lower()
        if "nosuchtagset" in low and not bucket.startswith(f"{identity.name_prefix}-"):
            return "foreign", bucket_region
        return "unknown", bucket_region
    if has_ownership_tags(tag_resp.get("TagSet") or [], stack, identity, phase=phase):
        status = "owned" if bucket_region == aws.region else "wrong-region"
        return status, bucket_region
    return "foreign", bucket_region


def verify_bucket_ownership(
    aws: AwsCli,
    stack: str,
    bucket: str,
    identity: DaplabIdentity,
    phase: str = DEFAULT_PHASE,
) -> None:
    """Refuse to overwrite, sync-delete, or destroy a pre-existing bucket unless its tags prove stack ownership."""
    try:
        bucket_region = _bucket_region(aws, bucket, identity.account_id)
        tag_resp = aws.call_json(
            [
                "s3api",
                "get-bucket-tagging",
                "--bucket",
                bucket,
                "--expected-bucket-owner",
                identity.account_id,
            ]
        )
    except AwsError as exc:
        raise AwsError(
            f"refusing to modify or delete pre-existing S3 bucket {bucket!r}: cannot verify ownership tags ({exc})"
        ) from exc
    if bucket_region != aws.region:
        raise AwsError(
            f"refusing to modify or delete S3 bucket {bucket!r}: bucket region "
            f"{bucket_region!r} does not match {aws.region!r}"
        )
    if not has_ownership_tags(tag_resp.get("TagSet") or [], stack, identity, phase=phase):
        raise AwsError(
            f"refusing to modify or delete pre-existing S3 bucket {bucket!r}: "
            "ownership tags do not match this DAPLab project, owner, and stack"
        )


def ensure_bucket(
    aws: AwsCli,
    stack: str,
    bucket: str,
    identity: DaplabIdentity,
    public_site: bool = False,
    phase: str = DEFAULT_PHASE,
) -> str:
    if not BUCKET_RE.fullmatch(bucket):
        raise AwsError(f"invalid S3 bucket name {bucket!r}")
    if not bucket.startswith(f"{identity.name_prefix}-"):
        raise AwsError(
            f"S3 bucket name must follow the DAPLab {identity.name_prefix}-<purpose> convention"
        )
    bstate = _classify_head_bucket(aws, bucket, identity.account_id)
    created = bstate == "missing"
    if bstate == "missing":
        create_args = ["s3api", "create-bucket", "--bucket", bucket]
        create_config: dict[str, object] = {
            "Tags": resource_tags(stack, identity, bucket, phase=phase)
        }
        if aws.region != "us-east-1":
            create_config["LocationConstraint"] = aws.region
        create_args.extend(
            ["--create-bucket-configuration", json.dumps(create_config)]
        )
        aws.call_json(create_args)
    else:
        verify_bucket_ownership(aws, stack, bucket, identity, phase=phase)
    try:
        tagging = json.dumps({"TagSet": resource_tags(stack, identity, bucket, phase=phase)})
        aws.call_text(
            [
                "s3api",
                "put-bucket-tagging",
                "--bucket",
                bucket,
                "--tagging",
                tagging,
                "--expected-bucket-owner",
                identity.account_id,
            ],
            check=True,
        )
        encryption = json.dumps(
            {
                "Rules": [
                    {
                        "ApplyServerSideEncryptionByDefault": {
                            "SSEAlgorithm": "AES256"
                        }
                    }
                ]
            }
        )
        aws.call_text(
            [
                "s3api",
                "put-bucket-encryption",
                "--bucket",
                bucket,
                "--server-side-encryption-configuration",
                encryption,
                "--expected-bucket-owner",
                identity.account_id,
            ],
            check=True,
        )
        if public_site:
            aws.call_text(
                [
                    "s3api",
                    "put-public-access-block",
                    "--bucket",
                    bucket,
                    "--public-access-block-configuration",
                    "BlockPublicAcls=false,IgnorePublicAcls=false,BlockPublicPolicy=false,RestrictPublicBuckets=false",
                    "--expected-bucket-owner",
                    identity.account_id,
                ],
                check=True,
            )
            website = json.dumps({"IndexDocument": {"Suffix": "index.html"}})
            aws.call_text(
                [
                    "s3api",
                    "put-bucket-website",
                    "--bucket",
                    bucket,
                    "--website-configuration",
                    website,
                    "--expected-bucket-owner",
                    identity.account_id,
                ],
                check=True,
            )
            policy = json.dumps(
                {
                    "Version": "2012-10-17",
                    "Statement": [
                        {
                            "Sid": "SitePublicRead",
                            "Effect": "Allow",
                            "Principal": "*",
                            "Action": ["s3:GetObject"],
                            "Resource": [f"arn:aws:s3:::{bucket}/*"],
                        }
                    ],
                }
            )
            aws.call_text(
                [
                    "s3api",
                    "put-bucket-policy",
                    "--bucket",
                    bucket,
                    "--policy",
                    policy,
                    "--expected-bucket-owner",
                    identity.account_id,
                ],
                check=True,
            )
        else:
            aws.call_text(
                [
                    "s3api",
                    "put-public-access-block",
                    "--bucket",
                    bucket,
                    "--public-access-block-configuration",
                    "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true",
                    "--expected-bucket-owner",
                    identity.account_id,
                ],
                check=True,
            )
    except BaseException:
        if created:
            aws.call_text(
                [
                    "s3api",
                    "delete-bucket",
                    "--bucket",
                    bucket,
                    "--expected-bucket-owner",
                    identity.account_id,
                ],
                check=False,
            )
        raise
    return bucket


def up(
    *,
    aws: AwsCli,
    identity: DaplabIdentity,
    stack: str = DEFAULT_STACK,
    phase: str = DEFAULT_PHASE,
    instance_type: str = DEFAULT_INSTANCE_TYPE,
    ami_id: str = "",
    ssh_cidr: str = "",
    vpc_id: str = "",
    subnet_id: str = "",
    spot: bool = False,
    root_gb: int = DEFAULT_ROOT_GB,
    data_gb: int = DEFAULT_DATA_GB,
    bucket: str = "",
    no_bucket: bool = False,
    public_site: bool = False,
    machine: str = "",
    runs_dir: Path = RUNS,
    http_getter: Callable[[str], str] | None = None,
) -> dict[str, Any]:
    validate_stack(stack)
    phase = validate_phase(phase)
    verify_region(aws)
    resolved_type = validate_instance_type(instance_type)
    machine_label = machine.strip() or default_machine_label(
        resolved_type,
        aws.region,
        phase=phase,
    )
    if not MACHINE_RE.fullmatch(machine_label):
        raise AwsError(f"invalid --machine {machine_label!r}")
    if root_gb < 64:
        raise AwsError("--root-gb must be at least 64 GiB")
    validate_data_gb(data_gb)

    cidr = detect_caller_cidr(ssh_cidr, http_getter=http_getter)
    prev = load_state(runs_dir, stack)
    verify_state_identity(prev, identity)
    verify_state_target(prev, region=aws.region, phase=phase)
    if aws.dry_run:
        plan = {
            "action": "up",
            "dry_run": True,
            "phase": phase,
            "stack": stack,
            "daplab_project": identity.project,
            "billing_tag1": identity.owner,
            "account_id": identity.account_id,
            "region": aws.region,
            "instance_type": resolved_type,
            "spot": spot,
            "root_gb": root_gb,
            "data_gb": data_gb,
            "ssh_cidr": cidr,
            "machine": machine_label,
            "resource_name_prefix": identity.resource_name(stack),
            "bucket": (
                None
                if no_bucket
                else (
                    bucket
                    or default_bucket_name(
                        stack,
                        identity.account_id,
                        aws.region,
                        identity,
                    )
                )
            ),
            "public_site": public_site,
        }
        print(json.dumps(plan, indent=2))
        return plan

    ident = require_caller_owner(aws, identity)
    active_children = [
        str(child)
        for child in (prev.get("parallel_stacks") or [])
        if isinstance(child, str) and child and child != stack
    ]
    if active_children:
        raise AwsError(
            f"stack {stack!r} has active parallel child stack(s) {', '.join(active_children)}; "
            "run status or collapse first"
        )
    discovered = discover_stack_resources(aws, stack, prev, identity, phase=phase)
    if discovered["wrong_region_buckets"]:
        raise AwsError(
            "owned AWS bucket exists outside us-east-1; remove it in its recorded "
            f"region first: {discovered['wrong_region_buckets']!r}"
        )
    if (
        discovered["unverified_resources"]
        or discovered["unverified_buckets"]
        or discovered["bucket_discovery_error"]
    ):
        raise AwsError(
            "cannot safely provision while AWS resource ownership is unresolved; "
            "run status and inspect the retained state"
        )
    active_instances = [
        i for i in discovered["instances"] if i["state"] in ("pending", "running", "stopping", "stopped")
    ]
    if active_instances:
        existing_id = active_instances[0]["instance_id"]
        raise AwsError(
            f"stack {stack!r} already has an EC2 instance {existing_id} ({active_instances[0]['state']}); "
            "run status or collapse with the same --daplab-project and --owner first"
        )

    resolved_ami = resolve_ubuntu_ami(aws, ami_id)
    state: dict[str, Any] = {
        "phase": phase,
        "stack": stack,
        "daplab_project": identity.project,
        "billing_tag1": identity.owner,
        "region": aws.region,
        "account_id": ident["account_id"],
        "caller_arn": ident["arn"],
        "instance_id": "",
        "instance_type": resolved_type,
        "ami_id": resolved_ami,
        "spot": spot,
        "root_gb": root_gb,
        "data_gb": data_gb,
        "public_ip": "",
        "ssh_cidr": cidr,
        "security_group_id": "",
        "key_name": "",
        "key_path": "",
        "bucket": "",
        "public_site": public_site,
        "machine": machine_label,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }

    key_name, pem_path = ensure_key_pair(aws, stack, identity, runs_dir, phase=phase)
    state["key_name"] = key_name
    state["key_path"] = str(pem_path)
    save_state(state, runs_dir, stack)

    sg_id = ensure_security_group(aws, stack, identity, cidr, vpc_id=vpc_id, phase=phase)
    state["security_group_id"] = sg_id
    save_state(state, runs_dir, stack)

    bucket_name = ""
    if not no_bucket:
        target_bucket = bucket.strip() or default_bucket_name(
            stack,
            ident["account_id"],
            aws.region,
            identity,
        )
        state["bucket"] = target_bucket
        save_state(state, runs_dir, stack)
        try:
            bucket_name = ensure_bucket(
                aws,
                stack,
                target_bucket,
                identity,
                public_site=public_site,
                phase=phase,
            )
        except BaseException:
            if (
                _classify_head_bucket(aws, target_bucket, identity.account_id)
                == "missing"
            ):
                state["bucket"] = ""
                save_state(state, runs_dir, stack)
            raise
        state["bucket"] = bucket_name
        save_state(state, runs_dir, stack)

    runs_dir.mkdir(parents=True, exist_ok=True)
    ud_path = runs_dir / f"{stack}-userdata.sh"
    ud_path.write_text(bootstrap_user_data(), encoding="utf-8")
    try:
        block_devices = [
            {
                "DeviceName": "/dev/sda1",
                "Ebs": {
                    "VolumeSize": root_gb,
                    "VolumeType": "gp3",
                    "DeleteOnTermination": True,
                    "Encrypted": True,
                },
            }
        ]
        if data_gb > 0:
            block_devices.append(
                {
                    "DeviceName": "/dev/sdf",
                    "Ebs": {
                        "VolumeSize": data_gb,
                        "VolumeType": "gp3",
                        "DeleteOnTermination": True,
                        "Encrypted": True,
                    },
                }
            )
        bdm = json.dumps(block_devices)
        launch_tags = [
            tag_spec(
                "instance",
                stack,
                identity,
                identity.resource_name(f"{stack}-worker"),
                phase=phase,
            ),
            tag_spec(
                "volume",
                stack,
                identity,
                identity.resource_name(f"{stack}-root"),
                phase=phase,
            ),
            tag_spec(
                "network-interface",
                stack,
                identity,
                identity.resource_name(f"{stack}-network"),
                phase=phase,
            ),
        ]
        if spot:
            launch_tags.append(
                tag_spec(
                    "spot-instances-request",
                    stack,
                    identity,
                    identity.resource_name(f"{stack}-spot-request"),
                    phase=phase,
                )
            )
        run_args = [
            "ec2",
            "run-instances",
            "--image-id",
            resolved_ami,
            "--instance-type",
            resolved_type,
            "--count",
            "1",
            "--key-name",
            key_name,
            "--security-group-ids",
            sg_id,
            "--block-device-mappings",
            bdm,
            "--user-data",
            f"file://{ud_path}",
            "--instance-initiated-shutdown-behavior",
            "terminate",
            "--tag-specifications",
            *launch_tags,
        ]
        if subnet_id:
            run_args.extend(["--subnet-id", subnet_id])
        if spot:
            run_args.extend(
                [
                    "--instance-market-options",
                    "MarketType=spot,SpotOptions={SpotInstanceType=one-time,InstanceInterruptionBehavior=terminate}",
                ]
            )
        if re.fullmatch(r"t[23]a?\..+", resolved_type):
            run_args.extend(["--credit-specification", "CpuCredits=standard"])
        launched = aws.call_json(run_args)
    finally:
        ud_path.unlink(missing_ok=True)

    inst_list = launched.get("Instances") or []
    if not inst_list or not inst_list[0].get("InstanceId"):
        raise AwsError("ec2 run-instances returned no InstanceId")
    instance_id = str(inst_list[0]["InstanceId"])
    state["instance_id"] = instance_id
    save_state(state, runs_dir, stack)

    aws.call_text(["ec2", "wait", "instance-running", "--instance-ids", instance_id])
    desc = aws.call_json(["ec2", "describe-instances", "--instance-ids", instance_id])
    inst_info = ((desc.get("Reservations") or [{}])[0].get("Instances") or [{}])[0]
    public_ip = str(inst_info.get("PublicIpAddress") or "")
    state["public_ip"] = public_ip
    save_state(state, runs_dir, stack)
    print(
        f"{phase} stack {stack!r} is UP in {aws.region}: instance={instance_id} ip={public_ip} "
        f"bucket={bucket_name or '(none)'}\n"
        "Collapse everything after testing with: ./leaderboard/aws_runner.sh collapse "
        f"--phase {shlex.quote(phase)} "
        f"--daplab-project {shlex.quote(identity.project)} "
        f"--owner {shlex.quote(identity.owner)} "
        f"--daplab-account-id {shlex.quote(identity.account_id)} "
        f"--stack {shlex.quote(stack)}",
        flush=True,
    )
    return state


def delete_bucket_objects(
    aws: AwsCli,
    bucket: str,
    objects: list[dict[str, str]],
    identity: DaplabIdentity,
) -> None:
    for index in range(0, len(objects), 1000):
        batch = json.dumps(
            {"Objects": objects[index : index + 1000], "Quiet": True}
        )
        result = aws.call_json(
            [
                "s3api",
                "delete-objects",
                "--bucket",
                bucket,
                "--delete",
                batch,
                "--expected-bucket-owner",
                identity.account_id,
            ]
        )
        if result.get("Errors"):
            raise AwsError(
                f"S3 reported object deletion errors for {bucket!r}: "
                f"{result['Errors']!r}"
            )


def sync_site_bucket(
    aws: AwsCli,
    source: Path,
    bucket: str,
    identity: DaplabIdentity,
) -> None:
    """Upload one static site and remove stale keys with account-bound S3 calls."""
    local_files: dict[str, Path] = {}
    for path in sorted(source.rglob("*")):
        if path.is_symlink():
            raise AwsError(f"refusing to upload symlink from assembled site: {path}")
        if path.is_file():
            local_files[path.relative_to(source).as_posix()] = path

    listed = aws.call_json(
        [
            "s3api",
            "list-objects-v2",
            "--bucket",
            bucket,
            "--expected-bucket-owner",
            identity.account_id,
        ]
    )
    remote_keys = {
        str(item.get("Key") or "")
        for item in (listed.get("Contents") or [])
        if item.get("Key")
    }
    for key, path in local_files.items():
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        aws.call_text(
            [
                "s3api",
                "put-object",
                "--bucket",
                bucket,
                "--key",
                key,
                "--body",
                str(path),
                "--content-type",
                content_type,
                "--expected-bucket-owner",
                identity.account_id,
            ]
        )

    stale = sorted(remote_keys - local_files.keys())
    delete_bucket_objects(
        aws,
        bucket,
        [{"Key": key} for key in stale],
        identity,
    )


def restore_records(
    aws: AwsCli,
    identity: DaplabIdentity,
    stack: str,
    board: Path,
    runs_dir: Path,
    phase: str = DEFAULT_PHASE,
) -> None:
    bucket = str(load_state(runs_dir, stack).get("bucket") or "")
    if not bucket:
        return
    verify_bucket_ownership(aws, stack, bucket, identity, phase=phase)
    objects = aws.call_json([
        "s3api", "list-objects-v2", "--bucket", bucket,
        "--expected-bucket-owner", identity.account_id,
    ])
    systems = system_catalog()
    for item in objects.get("Contents") or []:
        key = str(item.get("Key") or "")
        parts = Path(key).parts
        if (
            len(parts) < 4
            or parts[0] not in systems
            or parts[1] not in ("macro", "verbs")
            or not key.endswith(".json")
            or not re.fullmatch(r"[A-Za-z0-9_./-]+", key)
            or ".." in parts
        ):
            continue
        target = board / key
        if target.is_symlink() or not target.resolve().is_relative_to(board.resolve()):
            raise AwsError(f"refusing to restore a record through a symlink: {target}")
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(prefix=".aws-record-", dir=target.parent)
        os.close(fd)
        try:
            aws.call_text([
                "s3api", "get-object", "--bucket", bucket, "--key", key,
                "--expected-bucket-owner", identity.account_id, temp_name,
            ])
            os.replace(temp_name, target)
        finally:
            Path(temp_name).unlink(missing_ok=True)


def deploy_site(
    *,
    aws: AwsCli,
    identity: DaplabIdentity,
    stack: str = DEFAULT_STACK,
    phase: str = DEFAULT_PHASE,
    bucket: str = "",
    board: Path = BOARD,
    runs_dir: Path = RUNS,
) -> dict[str, Any]:
    validate_stack(stack)
    phase = validate_phase(phase)
    verify_region(aws)
    state = load_state(runs_dir, stack)
    verify_state_identity(state, identity)
    verify_state_target(state, region=aws.region)
    target_bucket = bucket.strip() or str(state.get("bucket") or "")
    target = board / ".site" / "alpha"
    if aws.dry_run:
        plan = {
            "action": "deploy-site",
            "dry_run": True,
            "phase": phase,
            "stack": stack,
            "daplab_project": identity.project,
            "billing_tag1": identity.owner,
            "account_id": identity.account_id,
            "site_dir": str(target),
            "bucket": target_bucket or None,
        }
        print(json.dumps(plan, indent=2))
        return plan
    require_caller_owner(aws, identity)
    verify_state_target(state, region=aws.region)
    if not target_bucket:
        raise AwsError(
            f"no AWS S3 bucket recorded for stack {stack!r}; pass --bucket <name> or run 'up' without --no-bucket"
        )
    target = site.assemble("alpha", board)
    if (
        _classify_head_bucket(aws, target_bucket, identity.account_id)
        != "exists"
    ):
        raise AwsError(f"S3 bucket {target_bucket!r} does not exist; run 'up' first")
    verify_bucket_ownership(aws, stack, target_bucket, identity, phase=phase)
    sync_site_bucket(aws, target, target_bucket, identity)
    presigned = aws.call_text(
        [
            "s3",
            "presign",
            f"s3://{target_bucket}/index.html",
            "--expires-in",
            "3600",
        ],
        check=False,
    )
    presigned_url = (presigned.stdout or "").strip() if presigned.returncode == 0 else ""
    website_url = (
        f"http://{target_bucket}.s3-website-{aws.region}.amazonaws.com"
        if state.get("public_site")
        else ""
    )
    result = {
        "phase": phase,
        "stack": stack,
        "daplab_project": identity.project,
        "billing_tag1": identity.owner,
        "account_id": identity.account_id,
        "site_dir": str(target),
        "bucket": target_bucket,
        "website_url": website_url,
        "presigned_index_url": presigned_url,
    }
    print(f"site synced from {target} to s3://{target_bucket}/", flush=True)
    if website_url:
        print(f"Public site URL: {website_url}", flush=True)
    elif presigned_url:
        print(
            f"Presigned index.html object URL (1h, single object only; relative CSS/JS require local serve or --public-site): "
            f"{presigned_url}",
            flush=True,
        )
    print("Serve the full multi-asset site locally with: python -m leaderboard.serve --phase alpha", flush=True)
    return result


def publish_frontend(
    *,
    aws: AwsCli,
    identity: DaplabIdentity,
    ssh_cidr: str = "",
    board: Path = BOARD,
    runs_dir: Path = RUNS,
    cmd_runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
    http_getter: Callable[[str], str] | None = None,
) -> None:
    """Push generated data to the AWS frontend without giving it AWS credentials."""
    verify_region(aws)
    require_caller_owner(aws, identity)
    target = board / ".site" / "alpha"
    relative_paths = [Path("data.js"), Path("macro-data.js")]
    for name in system_catalog():
        for kind in ("macro", "verbs"):
            relative_paths.extend(
                path.relative_to(target)
                for path in sorted((target / name / kind).glob("*/*.json"))
            )
    missing = [path for path in relative_paths[:2] if not (target / path).is_file()]
    if missing:
        raise AwsError(f"site is not assembled: missing {', '.join(map(str, missing))}")

    frontend_name = identity.resource_name("prod-frontend")
    response = aws.call_json([
        "ec2", "describe-instances", "--filters",
        f"Name=tag:Name,Values={frontend_name}",
        f"Name=tag:project,Values={identity.project}",
        f"Name=tag:billing-tag1,Values={identity.owner}",
    ])
    instances = [
        instance
        for reservation in (response.get("Reservations") or [])
        for instance in (reservation.get("Instances") or [])
        if str((instance.get("State") or {}).get("Name") or "") == "running"
    ]
    if len(instances) != 1:
        raise AwsError(
            f"expected one running frontend named {frontend_name!r}, found {len(instances)}"
        )
    instance = instances[0]
    public_ip = str(instance.get("PublicIpAddress") or "")
    security_groups = instance.get("SecurityGroups") or []
    if not public_ip or len(security_groups) != 1:
        raise AwsError(
            f"frontend {frontend_name!r} needs one security group and a public IPv4 address"
        )
    group_id = str(security_groups[0].get("GroupId") or "")
    cidr = detect_caller_cidr(ssh_cidr, http_getter=http_getter)

    rules = aws.call_json([
        "ec2", "describe-security-group-rules", "--filters",
        f"Name=group-id,Values={group_id}",
    ]).get("SecurityGroupRules") or []
    existing_rule = next((
        rule for rule in rules
        if not rule.get("IsEgress")
        and str(rule.get("IpProtocol") or "") == "tcp"
        and rule.get("FromPort") == 22
        and rule.get("ToPort") == 22
        and str(rule.get("CidrIpv4") or "") == cidr
    ), None)
    created_rule_id = ""
    filelist_path: Path | None = None
    try:
        if existing_rule is None:
            created = aws.call_json([
                "ec2", "authorize-security-group-ingress",
                "--group-id", group_id,
                "--protocol", "tcp",
                "--port", "22",
                "--cidr", cidr,
                "--tag-specifications",
                tag_spec(
                    "security-group-rule",
                    "branchbench-prod-frontend",
                    identity,
                    identity.resource_name("prod-frontend-ssh"),
                    phase="prod",
                ),
            ])
            created_rules = created.get("SecurityGroupRules") or []
            created_rule_id = str((created_rules[0] if created_rules else {}).get("SecurityGroupRuleId") or "")
            if not created_rule_id:
                raise AwsError("AWS did not return the temporary frontend SSH rule ID")

        runs_dir.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(prefix="prod-frontend-files-", dir=runs_dir)
        filelist_path = Path(temp_name)
        with os.fdopen(fd, "w", encoding="utf-8") as filelist:
            for path in relative_paths:
                filelist.write(f"{path.as_posix()}\n")

        ssh_opts = [
            "-o", "BatchMode=yes",
            "-o", "StrictHostKeyChecking=accept-new",
            "-o", "ConnectTimeout=15",
            "-o", "ConnectionAttempts=10",
        ]
        ssh_target = f"actions@{public_ip}"
        if cmd_runner(["ssh", *ssh_opts, ssh_target, "test -w /var/www/html"]).returncode != 0:
            raise AwsError(
                "cannot SSH to the frontend or /var/www/html is not writable; "
                "authorize the maintainer's public key for the frontend actions account"
            )
        ssh_rsh = f"ssh {' '.join(shlex.quote(option) for option in ssh_opts)}"
        sync = [
            "rsync", "-az",
            f"--files-from={filelist_path}",
            "-e", ssh_rsh,
            f"{target}/",
            f"{ssh_target}:/var/www/html/",
        ]
        if cmd_runner(sync).returncode != 0:
            raise AwsError(f"failed to publish site data to {ssh_target}:/var/www/html/")
        print(f"site data published to http://{public_ip}/", flush=True)
    finally:
        if filelist_path is not None:
            filelist_path.unlink(missing_ok=True)
        if created_rule_id:
            aws.call_text([
                "ec2", "revoke-security-group-ingress",
                "--group-id", group_id,
                "--security-group-rule-ids", created_rule_id,
            ])


def write_sync_filelist(runs_dir: Path, stack: str, root: Path = ROOT) -> Path:
    """Write an explicit allowlist of git-tracked regular files and safe git object/ref regular files (never untracked files or .git/config)."""
    runs_dir.mkdir(parents=True, exist_ok=True)
    filelist_path = runs_dir / f"{stack}-sync-files.txt"
    tracked: list[str] = []
    try:
        res = subprocess.run(
            ["git", "-C", str(root), "ls-files"],
            capture_output=True,
            text=True,
            check=True,
        )
    except Exception as exc:
        raise AwsError(f"cannot enumerate git-tracked files in {root}: {exc}") from exc
    for line in res.stdout.splitlines():
        rel = line.strip()
        if not rel:
            continue
        if (
            rel == ".env"
            or rel.startswith(".env.")
            or rel.endswith((".pem", ".key"))
            or rel.startswith("leaderboard/.site/")
            or rel.startswith("leaderboard/.runs/")
        ):
            continue
        candidate = root / rel
        if candidate.is_file() and not candidate.is_symlink():
            tracked.append(rel)
    for git_file in (".git/HEAD", ".git/packed-refs"):
        gf_path = root / git_file
        if gf_path.is_file() and not gf_path.is_symlink():
            tracked.append(git_file)
    for git_dir in (".git/refs", ".git/objects"):
        gd_path = root / git_dir
        if gd_path.is_dir() and not gd_path.is_symlink():
            for child in sorted(gd_path.rglob("*")):
                if child.is_file() and not child.is_symlink() and not child.name.endswith(".tmp"):
                    tracked.append(child.relative_to(root).as_posix())
    if not tracked:
        raise AwsError(f"git ls-files returned no syncable files in {root}")
    filelist_path.write_text("\n".join(dict.fromkeys(tracked)) + "\n", encoding="utf-8")
    return filelist_path


_GIT_CLEAN_PATHSPECS = (
    "leaderboard",
    "pyproject.toml",
    "uv.lock",
    ":!leaderboard/*/macro/*",
    ":!leaderboard/*/verbs/*",
    ":!leaderboard/.runs/*",
    ":!leaderboard/.site/*",
)


def reconstruct_synced_git_index(repo_dir: Path) -> None:
    """Populate .git/index from HEAD in a synced repository and verify that tracked paths are clean."""
    for git_args in (
        ["git", "-C", str(repo_dir), "read-tree", "HEAD"],
        ["git", "-C", str(repo_dir), "update-index", "-q", "--refresh"],
    ):
        res = subprocess.run(git_args, capture_output=True, text=True)
        if res.returncode != 0:
            detail = (res.stderr or res.stdout or "").strip()
            raise AwsError(f"{' '.join(git_args)} failed: {detail or f'exit {res.returncode}'}")
    st = subprocess.run(
        [
            "git",
            "-C",
            str(repo_dir),
            "status",
            "--porcelain",
            "--",
            *_GIT_CLEAN_PATHSPECS,
        ],
        capture_output=True,
        text=True,
    )
    if st.returncode != 0 or st.stdout.strip():
        raise AwsError(f"synced repository {repo_dir} is not clean after index reconstruction: {st.stdout.strip()}")


def build_activate_sync_script(sync_dir: str = "~/BranchBench2-Leaderboard.sync") -> str:
    """Validate a staged sync directory and update the fresh worker checkout."""
    pathspecs = " ".join(shlex.quote(p) for p in _GIT_CLEAN_PATHSPECS)
    return (
        f"git -C {sync_dir} read-tree HEAD && "
        f"git -C {sync_dir} update-index -q --refresh && "
        f'test -z "$(git -C {sync_dir} status --porcelain -- {pathspecs})" && '
        "test ! -e ~/BranchBench2-Leaderboard && "
        f"mv {sync_dir} ~/BranchBench2-Leaderboard"
    )


def worker_ssh_options(key_path: str) -> list[str]:
    """SSH options of a controller session with a fresh worker."""
    return [
        "-i",
        key_path,
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=15",
        "-o",
        "ServerAliveInterval=30",
        "-o",
        "ServerAliveCountMax=6",
    ]


def validate_engine_override(engine_commit: str, systems: str, client_location: str) -> None:
    if not engine_commit:
        return
    if not re.fullmatch(r"[0-9a-f]{40}", engine_commit):
        raise AwsError("--engine-commit must be one full Git SHA")
    if not systems.strip() or any(not re.fullmatch(r"[a-z][a-z0-9_]*", name) for name in systems.replace(",", " ").split()):
        raise AwsError("an engine PR requires explicit system package names")
    if client_location.strip():
        raise AwsError("engine PR workers do not receive hosted-service credentials")


def validate_selection(scales: str, verbs: str, axes: str, macro_mode: str, micro_deadline_min: float | None,
                       macro_deadline_min: float | None, batch_deadline_min: float, resume: bool,
                       engine_commit: str) -> tuple[list[int], list[str], list[str]]:
    """The batch selection as the worker will read it. The `run` command checks it
    before it creates a worker, so a wrong option never leaves compute running."""
    try:
        selected_scales = aws_worker.parse_scales_arg(scales)
        selected_verbs = aws_worker.parse_names_arg(verbs, set(aws_worker.VERBS), "--verbs")
        selected_axes = aws_worker.parse_names_arg(
            axes, {axis.name for axis in aws_worker.AXES} | {axis.key for axis in aws_worker.AXES}, "--axes")
    except RuntimeError as error:
        raise AwsError(str(error)) from None
    if macro_mode not in aws_worker.MACRO_MODES:
        raise AwsError(f"--macro-mode must be one of {', '.join(aws_worker.MACRO_MODES)}, got {macro_mode!r}")
    if not math.isfinite(batch_deadline_min) or batch_deadline_min <= 0:
        raise AwsError("--batch-deadline-min must be a finite positive number")
    for flag, value in (("--micro-deadline-min", micro_deadline_min), ("--macro-deadline-min", macro_deadline_min)):
        if value is not None and not (math.isfinite(value) and 0 < value <= batch_deadline_min):
            raise AwsError(f"{flag} must be positive and no longer than the batch deadline")
    if resume and engine_commit:
        raise AwsError("--resume applies to published records, not to an engine PR run")
    return selected_scales, selected_verbs, selected_axes


def run_benchmarks(
    *,
    aws: AwsCli,
    identity: DaplabIdentity,
    stack: str = DEFAULT_STACK,
    phase: str = DEFAULT_PHASE,
    instance_type: str = DEFAULT_INSTANCE_TYPE,
    preset: str = "mini",
    lane: str = "all",
    systems: str = "",
    scales: str = "",
    verbs: str = "",
    axes: str = "",
    macro_mode: str = "simulation",
    micro_deadline_min: float | None = None,
    macro_deadline_min: float | None = None,
    resume: bool = False,
    engine_commit: str = "",
    client_location: str = "",
    machine: str = "",
    batch_deadline_min: float = 300.0,
    profile_mode: str = "economic",
    restore_records_before: bool = True,
    assemble_site_after: bool = True,
    scope_pull: bool = False,
    deploy_site_after: bool = True,
    collapse_after: bool = False,
    board: Path = BOARD,
    runs_dir: Path = RUNS,
    cmd_runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
) -> int:
    validate_stack(stack)
    phase = validate_phase(phase)
    verify_region(aws)
    resolved_type = validate_instance_type(instance_type)
    if preset not in ("mini", "full"):
        raise AwsError(f"--preset must be mini or full, got {preset!r}")
    if lane not in ("all", "micro", "macro"):
        raise AwsError(f"--lane must be all, micro, or macro, got {lane!r}")
    validate_engine_override(engine_commit, systems, client_location)
    if engine_commit and deploy_site_after:
        raise AwsError("engine PR results are CI artifacts, not published records")
    if not math.isfinite(batch_deadline_min) or batch_deadline_min <= 0:
        raise AwsError("--batch-deadline-min must be a finite positive number")
    selected_scales, selected_verbs, selected_axes = validate_selection(
        scales, verbs, axes, macro_mode, micro_deadline_min, macro_deadline_min, batch_deadline_min, resume, engine_commit)
    if profile_mode == "paper":
        raise AwsError(
            "--profile-mode paper requires separated client and database VMs (paper_separated_vms); "
            "the single-VM AWS worker only supports --profile-mode economic (economic_single_vm)"
        )
    if profile_mode not in ("economic", "economic_single_vm"):
        raise AwsError(f"--profile-mode must be economic, got {profile_mode!r}")
    state = load_state(runs_dir, stack)
    verify_state_identity(state, identity)
    verify_state_target(state, region=aws.region)
    key_path = str(key_file_path(runs_dir, stack))
    machine_label = machine.strip() or str(state.get("machine") or default_machine_label(resolved_type, aws.region, phase=phase))
    if not MACHINE_RE.fullmatch(machine_label):
        raise AwsError(f"invalid --machine {machine_label!r}")

    worker_cmd = [
        "./leaderboard/aws_worker.sh",
        "--machine",
        machine_label,
        "--preset",
        preset,
        "--data-mount",
        "/mnt/nvme/branchbench",
        "--batch-deadline-min",
        f"{batch_deadline_min:g}",
    ]
    if lane in ("micro", "macro"):
        worker_cmd.extend(["--lane", lane])
    if systems.strip():
        worker_cmd.extend(["--systems", systems.strip()])
    if scales.strip():
        worker_cmd.extend(["--scales", ",".join(map(str, selected_scales))])
    if selected_verbs:
        worker_cmd.extend(["--verbs", ",".join(selected_verbs)])
    if selected_axes:
        worker_cmd.extend(["--axes", ",".join(selected_axes)])
    if macro_mode != "simulation":
        worker_cmd.extend(["--macro-mode", macro_mode])
    if micro_deadline_min is not None:
        worker_cmd.extend(["--micro-deadline-min", f"{micro_deadline_min:g}"])
    if macro_deadline_min is not None:
        worker_cmd.extend(["--macro-deadline-min", f"{macro_deadline_min:g}"])
    if resume:
        worker_cmd.append("--resume")
    if client_location.strip():
        worker_cmd.extend(["--client-location", client_location.strip()])
    if engine_commit:
        worker_cmd = [
            "uv", "run", "--frozen", "--with",
            f"db-fork @ git+https://github.com/branch-bench/BranchBench2.git@{engine_commit}",
            "python", "-m", "leaderboard.aws_worker", *worker_cmd[1:],
        ]

    if aws.dry_run:
        plan = {
            "action": "run",
            "dry_run": True,
            "phase": phase,
            "stack": stack,
            "daplab_project": identity.project,
            "billing_tag1": identity.owner,
            "account_id": identity.account_id,
            "profile_mode": profile_mode,
            "public_ip": "<verified from the owned EC2 instance during a live run>",
            "remote_cmd": shlex.join(worker_cmd),
            "deploy_site_after": deploy_site_after,
            "collapse_after": collapse_after,
        }
        print(json.dumps(plan, indent=2))
        return 0

    require_caller_owner(aws, identity)
    verify_state_target(state, region=aws.region)
    owned_instance = running_owned_instance(aws, stack, state, identity, phase=phase)
    if state.get("run_started_at"):
        raise AwsError("this AWS worker already ran; collapse it before starting a fresh worker")
    public_ip = owned_instance["public_ip"]
    if not Path(key_path).is_file():
        raise AwsError(f"SSH key {key_path} not found; run 'collapse' before starting a new worker")
    state["run_started_at"] = dt.datetime.now(dt.timezone.utc).isoformat()
    save_state(state, runs_dir, stack)

    ssh_opts = worker_ssh_options(key_path)
    ssh_target = f"ubuntu@{public_ip}"
    ssh_rsh = f"ssh {' '.join(shlex.quote(o) for o in ssh_opts)}"
    collapse_failed = False
    collapse_armed = True
    sync_token = f"{os.getpid()}_{threading.get_ident()}_{int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000)}"
    sync_dir = f"~/BranchBench2-Leaderboard.sync.{sync_token}"

    signal_guard = (
        runtime.catch_sigterm()
        if threading.current_thread() is threading.main_thread()
        else nullcontext()
    )
    with signal_guard:
        try:
            if restore_records_before and not engine_commit:
                restore_records(aws, identity, stack, board, runs_dir, phase=phase)
            # 1. Wait for the fresh worker to finish bootstrapping and prepare staging dir
            wait_script = (
                "for i in $(seq 1 90); do "
                f"if [ -f {WORKER_READY_FILE} ]; then "
                f"rm -rf {sync_dir} && mkdir -p {sync_dir} && exit 0; "
                "fi; "
                "sleep 5; "
                "done; exit 1"
            )
            wait_cmd = [
                "ssh",
                *ssh_opts,
                "-o",
                "ConnectionAttempts=10",
                ssh_target,
                wait_script,
            ]
            wait_res = cmd_runner(wait_cmd)
            if wait_res.returncode != 0:
                raise AwsError(
                    f"timed out waiting for cloud-init bootstrap ({WORKER_READY_FILE}) on {ssh_target}"
                )

            # 2. Sync only git-tracked regular files and safe .git metadata into per-invocation staging dir (portable across GNU rsync and macOS openrsync)
            filelist_path = write_sync_filelist(runs_dir, stack, ROOT)
            try:
                sync_up = [
                    "rsync",
                    "-az",
                    f"--files-from={filelist_path}",
                    "-e",
                    ssh_rsh,
                    f"{ROOT}/",
                    f"{ssh_target}:{sync_dir}/",
                ]
                if cmd_runner(sync_up).returncode != 0:
                    raise AwsError(f"failed to rsync repository to {ssh_target}:{sync_dir}/")
            finally:
                filelist_path.unlink(missing_ok=True)

            catalog = system_catalog()
            selected_tokens = (
                set(systems.replace(",", " ").split())
                if systems.strip()
                else {name for name, meta in catalog.items() if meta.get("hosted") != "yes" or client_location.strip()}
            )
            unknown = selected_tokens - catalog.keys()
            if unknown and not engine_commit:
                raise AwsError(f"unknown system(s): {', '.join(sorted(unknown))}")

            # 2b. For a resumed batch, give the worker the records this controller already holds for the selected
            # systems, so the worker skips their steps and runs only the missing ones.
            if resume:
                resume_up = [
                    "rsync",
                    "-az",
                    *(rule for name in sorted(selected_tokens) for rule in (
                        f"--include=/{name}/", f"--include=/{name}/verbs/***", f"--include=/{name}/macro/***")),
                    "--exclude=*",
                    "-e",
                    ssh_rsh,
                    f"{board}/",
                    f"{ssh_target}:{sync_dir}/leaderboard/",
                ]
                if cmd_runner(resume_up).returncode != 0:
                    raise AwsError(f"failed to rsync completed records to {ssh_target}:{sync_dir}/leaderboard/")

            # 3. Reconstruct .git/index in staging dir, activate the checkout, and execute the worker
            env_stdin = "" if engine_commit else "".join(
                f"export {k}={shlex.quote(os.environ[k])}\n"
                for k in sorted(
                    {key for name in selected_tokens for key in catalog[name].get("credentials", [])}
                )
                for val in (os.environ.get(k),)
                if val
            )
            deadman_min = max(15, int(batch_deadline_min) + 15)
            activate_sync = build_activate_sync_script(sync_dir)
            remote_steps = [
                'export PATH="$HOME/.local/bin:$PATH"',
                f"trap 'rm -rf {sync_dir}' EXIT",
                f"sudo -n /sbin/shutdown -P +{deadman_min} >/dev/null 2>&1",
                *(["eval \"$(cat)\""] if env_stdin else []),
                activate_sync,
                "cd ~/BranchBench2-Leaderboard",
                "uv sync --frozen",
                shlex.join(worker_cmd),
            ]
            remote_script = " && ".join(remote_steps)
            ssh_run_cmd = ["ssh", *ssh_opts, ssh_target, f"bash -lc {shlex.quote(remote_script)}"]
            collapse_armed = False
            if env_stdin:
                run_res = cmd_runner(ssh_run_cmd, input=env_stdin, text=True)
            else:
                run_res = cmd_runner(ssh_run_cmd)
            # 4. Pull macro and paper microbenchmark records back even if a step failed.
            board.mkdir(parents=True, exist_ok=True)
            pull_includes = (
                [
                    rule
                    for name in sorted(selected_tokens)
                    for rule in (f"--include=/{name}/", f"--include=/{name}/macro/***", f"--include=/{name}/verbs/***")
                ]
                if scope_pull and systems.strip()
                else ["--include=*/", "--include=*/macro/***", "--include=*/verbs/***"]
            )
            pull_cmd = [
                "rsync",
                *(["-rz", "--max-size=16m"] if engine_commit else ["-az"]),
                *pull_includes,
                "--exclude=*",
                "-e",
                ssh_rsh,
                f"{ssh_target}:~/BranchBench2-Leaderboard/leaderboard/",
                f"{board}/",
            ]
            if cmd_runner(pull_cmd).returncode != 0:
                raise PullFailedError(
                    f"failed to pull results from {ssh_target}; the worker and state were "
                    "retained, but the dead-man shutdown remains armed, so retry recovery promptly"
                )
            collapse_armed = True

            # 5. Build local leaderboard/.site/alpha
            if assemble_site_after and not engine_commit:
                site.assemble("alpha", board)
            if deploy_site_after and state.get("bucket"):
                deploy_site(
                    aws=aws,
                    identity=identity,
                    stack=stack,
                    phase=phase,
                    board=board,
                    runs_dir=runs_dir,
                )

            rc = run_res.returncode
        except KeyboardInterrupt:
            collapse_armed = True
            raise
        finally:
            if collapse_after and collapse_armed:
                col_res = collapse(
                    aws=aws,
                    identity=identity,
                    stack=stack,
                    phase=phase,
                    board=board,
                    runs_dir=runs_dir,
                    keep_bucket=True,
                    keep_local_site=True,
                )
                if not col_res.get("collapsed", True):
                    collapse_failed = True
    return 1 if collapse_failed and rc == 0 else rc


def run_parallel(
    *,
    aws: AwsCli,
    identity: DaplabIdentity,
    stack: str = DEFAULT_STACK,
    phase: str = DEFAULT_PHASE,
    instance_type: str = DEFAULT_INSTANCE_TYPE,
    ami_id: str = "",
    ssh_cidr: str = "",
    vpc_id: str = "",
    subnet_id: str = "",
    spot: bool = False,
    root_gb: int = DEFAULT_ROOT_GB,
    data_gb: int = DEFAULT_DATA_GB,
    bucket: str = "",
    no_bucket: bool = False,
    public_site: bool = False,
    machine: str = "",
    preset: str = "mini",
    lane: str = "all",
    systems: str = "",
    scales: str = "",
    verbs: str = "",
    axes: str = "",
    macro_mode: str = "simulation",
    micro_deadline_min: float | None = None,
    macro_deadline_min: float | None = None,
    resume: bool = False,
    engine_commit: str = "",
    client_location: str = "",
    batch_deadline_min: float = 300.0,
    profile_mode: str = "economic",
    max_parallel: int = 1,
    deploy_site_after: bool = True,
    board: Path = BOARD,
    runs_dir: Path = RUNS,
    cmd_runner: Callable[..., subprocess.CompletedProcess] = subprocess.run,
    http_getter: Callable[[str], str] | None = None,
) -> int:
    """Provision one isolated EC2 worker per selected system, running up to max_parallel concurrently."""
    if isinstance(max_parallel, bool) or not isinstance(max_parallel, int) or max_parallel < 1:
        raise AwsError(f"--max-parallel must be a positive integer, got {max_parallel!r}")
    validate_stack(stack)
    phase = validate_phase(phase)
    verify_region(aws)
    resolved_type = validate_instance_type(instance_type)
    validate_data_gb(data_gb)
    validate_engine_override(engine_commit, systems, client_location)
    validate_selection(scales, verbs, axes, macro_mode, micro_deadline_min,
                       macro_deadline_min, batch_deadline_min, resume, engine_commit)
    if profile_mode == "paper":
        raise AwsError(
            "--profile-mode paper requires separated client and database VMs (paper_separated_vms); "
            "the single-VM AWS worker only supports --profile-mode economic (economic_single_vm)"
        )
    if profile_mode not in ("economic", "economic_single_vm"):
        raise AwsError(f"--profile-mode must be economic, got {profile_mode!r}")

    selected = resolve_target_systems(systems, client_location, engine_commit)
    if not selected:
        raise AwsError("no systems selected to benchmark")

    if max_parallel == 1 or len(selected) <= 1:
        up(
            aws=aws,
            identity=identity,
            stack=stack,
            phase=phase,
            instance_type=resolved_type,
            ami_id=ami_id,
            ssh_cidr=ssh_cidr,
            vpc_id=vpc_id,
            subnet_id=subnet_id,
            spot=spot,
            root_gb=root_gb,
            data_gb=data_gb,
            bucket=bucket,
            no_bucket=no_bucket,
            public_site=public_site,
            machine=machine,
            runs_dir=runs_dir,
            http_getter=http_getter,
        )
        return run_benchmarks(
            aws=aws,
            identity=identity,
            stack=stack,
            phase=phase,
            instance_type=resolved_type,
            preset=preset,
            lane=lane,
            systems=systems,
            scales=scales,
            verbs=verbs,
            axes=axes,
            macro_mode=macro_mode,
            micro_deadline_min=micro_deadline_min,
            macro_deadline_min=macro_deadline_min,
            resume=resume,
            engine_commit=engine_commit,
            client_location=client_location,
            machine=machine,
            batch_deadline_min=batch_deadline_min,
            profile_mode=profile_mode,
            deploy_site_after=deploy_site_after and not engine_commit,
            collapse_after=True,
            board=board,
            runs_dir=runs_dir,
            cmd_runner=cmd_runner,
        )

    machine_label = machine.strip() or default_machine_label(resolved_type, aws.region, phase=phase)
    if not MACHINE_RE.fullmatch(machine_label):
        raise AwsError(f"invalid --machine {machine_label!r}")
    if root_gb < 64:
        raise AwsError("--root-gb must be at least 64 GiB")

    child_stacks = {name: parallel_worker_stack(stack, name) for name in selected}
    if len(set(child_stacks.values())) != len(selected):
        raise AwsError(
            f"parallel child stack names collided for stack {stack!r}: {child_stacks!r}; choose a shorter --stack"
        )
    cidr = detect_caller_cidr(ssh_cidr, http_getter=http_getter)
    worker_count = min(max_parallel, len(selected))

    if aws.dry_run:
        plan = {
            "action": "run-parallel",
            "dry_run": True,
            "phase": phase,
            "stack": stack,
            "daplab_project": identity.project,
            "billing_tag1": identity.owner,
            "account_id": identity.account_id,
            "region": aws.region,
            "instance_type": resolved_type,
            "spot": spot,
            "root_gb": root_gb,
            "data_gb": data_gb,
            "ssh_cidr": cidr,
            "machine": machine_label,
            "preset": preset,
            "lane": lane,
            "macro_mode": macro_mode,
            "profile_mode": profile_mode,
            "max_parallel": worker_count,
            "bucket": (
                None
                if no_bucket or engine_commit
                else (
                    bucket
                    or default_bucket_name(stack, identity.account_id, aws.region, identity)
                )
            ),
            "deploy_site_after": deploy_site_after and not engine_commit,
            "workers": [
                {"system": name, "stack": child_stacks[name], "machine": machine_label}
                for name in selected
            ],
        }
        print(json.dumps(plan, indent=2))
        return 0

    ident = require_caller_owner(aws, identity)
    prev = load_state(runs_dir, stack)
    verify_state_identity(prev, identity)
    verify_state_target(prev, region=aws.region, phase=phase)
    active_children = [
        str(child)
        for child in (prev.get("parallel_stacks") or [])
        if isinstance(child, str) and child and child != stack
    ]
    if active_children:
        raise AwsError(
            f"stack {stack!r} has active parallel child stack(s) {', '.join(active_children)}; "
            "run status or collapse first"
        )

    parent_bucket = ""
    if not engine_commit and not no_bucket:
        target_bucket = bucket.strip() or str(prev.get("bucket") or "") or default_bucket_name(
            stack, ident["account_id"], aws.region, identity
        )
        parent_bucket = ensure_bucket(
            aws, stack, target_bucket, identity, public_site=public_site, phase=phase
        )
    parent_state: dict[str, Any] = {
        **prev,
        "phase": phase,
        "stack": stack,
        "daplab_project": identity.project,
        "billing_tag1": identity.owner,
        "region": aws.region,
        "account_id": ident["account_id"],
        "caller_arn": ident["arn"],
        "instance_type": resolved_type,
        "machine": machine_label,
        "bucket": parent_bucket,
        "public_site": public_site,
        "parallel_stacks": list(child_stacks.values()),
    }
    save_state(parent_state, runs_dir, stack)

    if not engine_commit:
        restore_records(aws, identity, stack, board, runs_dir, phase=phase)

    def _run_one(system_name: str) -> tuple[str, int, str, bool]:
        cstack = child_stacks[system_name]
        try:
            up(
                aws=aws,
                identity=identity,
                stack=cstack,
                phase=phase,
                instance_type=resolved_type,
                ami_id=ami_id,
                ssh_cidr=cidr,
                vpc_id=vpc_id,
                subnet_id=subnet_id,
                spot=spot,
                root_gb=root_gb,
                data_gb=data_gb,
                no_bucket=True,
                machine=machine_label,
                runs_dir=runs_dir,
                http_getter=http_getter,
            )
            rc = run_benchmarks(
                aws=aws,
                identity=identity,
                stack=cstack,
                phase=phase,
                instance_type=resolved_type,
                preset=preset,
                lane=lane,
                systems=system_name,
                scales=scales,
                verbs=verbs,
                axes=axes,
                macro_mode=macro_mode,
                micro_deadline_min=micro_deadline_min,
                macro_deadline_min=macro_deadline_min,
                resume=resume,
                engine_commit=engine_commit,
                client_location=client_location,
                machine=machine_label,
                batch_deadline_min=batch_deadline_min,
                profile_mode=profile_mode,
                restore_records_before=False,
                assemble_site_after=False,
                scope_pull=True,
                deploy_site_after=False,
                collapse_after=True,
                board=board,
                runs_dir=runs_dir,
                cmd_runner=cmd_runner,
            )
            collapsed = not state_file_path(runs_dir, cstack).exists()
            return (system_name, rc, "", collapsed)
        except PullFailedError as exc:
            # Worker and state were retained so unpulled results can be recovered.
            return (system_name, 1, str(exc), False)
        except (AwsError, OSError, subprocess.SubprocessError) as exc:
            collapsed = True
            if state_file_path(runs_dir, cstack).exists():
                try:
                    col = collapse(
                        aws=aws,
                        identity=identity,
                        stack=cstack,
                        phase=phase,
                        keep_bucket=True,
                        keep_local_site=True,
                        board=board,
                        runs_dir=runs_dir,
                        _recurse_children=False,
                    )
                    collapsed = bool(col.get("collapsed", True))
                except (AwsError, OSError, subprocess.SubprocessError):
                    collapsed = False
            return (system_name, 1, str(exc), collapsed)

    results: dict[str, tuple[int, str, bool]] = {}
    signal_guard = (
        runtime.catch_sigterm()
        if threading.current_thread() is threading.main_thread()
        else nullcontext()
    )
    with signal_guard:
        pool = ThreadPoolExecutor(max_workers=worker_count)
        interrupted = False
        try:
            futures = {pool.submit(_run_one, name): name for name in selected}
            for future in as_completed(futures):
                sys_name, rc, err, collapsed = future.result()
                results[sys_name] = (rc, err, collapsed)
                status_text = "ok" if rc == 0 else f"failed (exit {rc}{': ' + err if err else ''})"
                print(f"[parallel {sys_name}] {status_text}", flush=True)
        except KeyboardInterrupt:
            interrupted = True
            pool.shutdown(wait=True, cancel_futures=True)
            remaining_after_interrupt: list[str] = []
            for name in selected:
                cstack = child_stacks[name]
                if not state_file_path(runs_dir, cstack).exists():
                    continue
                try:
                    col = collapse(
                        aws=aws,
                        identity=identity,
                        stack=cstack,
                        phase=phase,
                        keep_bucket=True,
                        keep_local_site=True,
                        board=board,
                        runs_dir=runs_dir,
                        _recurse_children=False,
                    )
                    if not col.get("collapsed", True):
                        remaining_after_interrupt.append(cstack)
                except (AwsError, OSError, subprocess.SubprocessError):
                    remaining_after_interrupt.append(cstack)
            if remaining_after_interrupt:
                parent_state["parallel_stacks"] = remaining_after_interrupt
                save_state(parent_state, runs_dir, stack)
            else:
                parent_state.pop("parallel_stacks", None)
                if parent_state.get("bucket"):
                    save_state(parent_state, runs_dir, stack)
                else:
                    state_file_path(runs_dir, stack).unlink(missing_ok=True)
            raise
        finally:
            if not interrupted:
                pool.shutdown(wait=True)

    remaining_children = [
        child_stacks[name] for name in selected if not results[name][2]
    ]
    if remaining_children:
        parent_state["parallel_stacks"] = remaining_children
        save_state(parent_state, runs_dir, stack)
    else:
        parent_state.pop("parallel_stacks", None)
        if parent_state.get("bucket"):
            save_state(parent_state, runs_dir, stack)
        else:
            state_file_path(runs_dir, stack).unlink(missing_ok=True)

    if not engine_commit:
        site.assemble("alpha", board)
        if deploy_site_after and parent_bucket:
            deploy_site(
                aws=aws,
                identity=identity,
                stack=stack,
                phase=phase,
                board=board,
                runs_dir=runs_dir,
            )

    return 0 if all(rc == 0 for rc, _, _ in results.values()) else 1


def status(
    *,
    aws: AwsCli,
    identity: DaplabIdentity,
    stack: str = DEFAULT_STACK,
    phase: str = DEFAULT_PHASE,
    board: Path = BOARD,
    runs_dir: Path = RUNS,
) -> dict[str, Any]:
    validate_stack(stack)
    phase = validate_phase(phase)
    verify_region(aws)
    state = load_state(runs_dir, stack)
    verify_state_identity(state, identity)
    verify_state_target(state, region=aws.region)
    local_site = board / ".site" / "alpha"
    child_stacks = [
        str(c)
        for c in (state.get("parallel_stacks") or [])
        if isinstance(c, str) and c and c != stack
    ]
    if aws.dry_run:
        info = {
            "phase": phase,
            "stack": stack,
            "daplab_project": identity.project,
            "billing_tag1": identity.owner,
            "account_id": identity.account_id,
            "dry_run": True,
            "state_file_exists": state_file_path(runs_dir, stack).is_file(),
            "local_site_exists": local_site.is_dir(),
            "recorded_parallel_stacks": child_stacks,
            "recorded_state": state,
        }
        print(json.dumps(info, indent=2))
        return info

    require_caller_owner(aws, identity)
    verify_state_target(state, region=aws.region)
    discovered = discover_stack_resources(aws, stack, state, identity, phase=phase)
    instances = list(discovered["instances"])
    volumes = list(discovered["volumes"])
    security_groups = list(discovered["security_groups"])
    key_pairs = list(discovered["key_pairs"])
    unverified_resources = list(discovered.get("unverified_resources") or [])
    candidate_buckets = list(discovered.get("buckets") or ([discovered["bucket"]] if discovered.get("bucket") else []))
    unverified_buckets = list(discovered.get("unverified_buckets") or [])
    wrong_region_buckets = list(discovered.get("wrong_region_buckets") or [])
    bucket_discovery_error = str(discovered.get("bucket_discovery_error") or "")

    seen_instances = {item["instance_id"] for item in instances}
    seen_volumes = {item["volume_id"] for item in volumes}
    for child in child_stacks:
        child_state = load_state(runs_dir, child)
        verify_state_identity(child_state, identity)
        verify_state_target(child_state, region=aws.region)
        child_discovered = discover_stack_resources(aws, child, child_state, identity, phase=phase)
        for inst in child_discovered["instances"]:
            if inst["instance_id"] not in seen_instances:
                seen_instances.add(inst["instance_id"])
                instances.append(inst)
        for vol in child_discovered["volumes"]:
            if vol["volume_id"] not in seen_volumes:
                seen_volumes.add(vol["volume_id"])
                volumes.append(vol)
        for sg in child_discovered["security_groups"]:
            if sg not in security_groups:
                security_groups.append(sg)
        for kp in child_discovered["key_pairs"]:
            if kp not in key_pairs:
                key_pairs.append(kp)
        for unv in child_discovered.get("unverified_resources") or []:
            if unv not in unverified_resources:
                unverified_resources.append(unv)
        for bkt in child_discovered.get("buckets") or []:
            if bkt not in candidate_buckets:
                candidate_buckets.append(bkt)
        for ubkt in child_discovered.get("unverified_buckets") or []:
            if ubkt not in unverified_buckets:
                unverified_buckets.append(ubkt)
        for wbkt in child_discovered.get("wrong_region_buckets") or []:
            if wbkt not in wrong_region_buckets:
                wrong_region_buckets.append(wbkt)
        if not bucket_discovery_error and child_discovered.get("bucket_discovery_error"):
            bucket_discovery_error = str(child_discovered["bucket_discovery_error"])

    existing_buckets = [
        bucket
        for bucket in candidate_buckets
        if _classify_head_bucket(aws, bucket, identity.account_id) == "exists"
    ]
    bucket_exists = bool(
        existing_buckets
        or unverified_buckets
        or wrong_region_buckets
        or bucket_discovery_error
    )
    active_compute = any(
        i["state"] in ("pending", "running", "stopping", "stopped") for i in instances
    )
    report = {
        "phase": phase,
        "stack": stack,
        "daplab_project": identity.project,
        "billing_tag1": identity.owner,
        "account_id": identity.account_id,
        "region": aws.region,
        "parallel_stacks": child_stacks,
        "instances": instances,
        "volumes": volumes,
        "security_groups": security_groups,
        "key_pairs": key_pairs,
        "unverified_resources": unverified_resources,
        "bucket": existing_buckets[0] if existing_buckets else None,
        "buckets": existing_buckets,
        "unverified_buckets": unverified_buckets,
        "wrong_region_buckets": wrong_region_buckets,
        "bucket_discovery_error": bucket_discovery_error or None,
        "local_site": str(local_site) if local_site.is_dir() else None,
        "state_file": str(state_file_path(runs_dir, stack)) if state_file_path(runs_dir, stack).is_file() else None,
        "collapsed": not (
            active_compute
            or volumes
            or security_groups
            or key_pairs
            or unverified_resources
            or bucket_exists
        ),
    }
    print(json.dumps(report, indent=2), flush=True)
    return report


def _empty_and_delete_bucket(
    aws: AwsCli,
    bucket: str,
    identity: DaplabIdentity,
    stack: str = DEFAULT_STACK,
    phase: str = DEFAULT_PHASE,
) -> bool:
    try:
        bstate = _classify_head_bucket(aws, bucket, identity.account_id)
    except AwsError:
        return False
    if bstate == "missing":
        return True
    try:
        verify_bucket_ownership(aws, stack, bucket, identity, phase=phase)
    except AwsError:
        return False
    try:
        current = aws.call_json(
            [
                "s3api",
                "list-objects-v2",
                "--bucket",
                bucket,
                "--expected-bucket-owner",
                identity.account_id,
            ]
        )
        delete_bucket_objects(
            aws,
            bucket,
            [
                {"Key": str(item["Key"])}
                for item in (current.get("Contents") or [])
                if item.get("Key")
            ],
            identity,
        )
    except AwsError:
        return False
    for _ in range(10):
        try:
            versions = aws.call_json(
                [
                    "s3api",
                    "list-object-versions",
                    "--bucket",
                    bucket,
                    "--expected-bucket-owner",
                    identity.account_id,
                ]
            )
        except AwsError:
            return False
        objs = [
            {"Key": str(item["Key"]), "VersionId": str(item["VersionId"])}
            for key in ("Versions", "DeleteMarkers")
            for item in (versions.get(key) or [])
            if item.get("Key") and item.get("VersionId")
        ]
        if not objs:
            break
        try:
            delete_bucket_objects(aws, bucket, objs, identity)
        except AwsError:
            return False
        if not versions.get("IsTruncated"):
            break
    del_res = aws.call_text(
        [
            "s3api",
            "delete-bucket",
            "--bucket",
            bucket,
            "--expected-bucket-owner",
            identity.account_id,
        ],
        check=False,
    )
    return del_res.returncode == 0


def collapse(
    *,
    aws: AwsCli,
    identity: DaplabIdentity,
    stack: str = DEFAULT_STACK,
    phase: str = DEFAULT_PHASE,
    keep_bucket: bool = False,
    keep_local_site: bool = False,
    board: Path = BOARD,
    runs_dir: Path = RUNS,
    _recurse_children: bool = True,
) -> dict[str, Any]:
    """Tear down every AWS and local resource created for <stack>."""
    validate_stack(stack)
    phase = validate_phase(phase)
    verify_region(aws)
    state = load_state(runs_dir, stack)
    verify_state_identity(state, identity)
    verify_state_target(state, region=aws.region, phase=phase)
    spath = state_file_path(runs_dir, stack)
    kpath = key_file_path(runs_dir, stack)
    local_site = board / ".site" / "alpha"
    child_stacks = [
        str(c)
        for c in (state.get("parallel_stacks") or [])
        if isinstance(c, str) and c and c != stack
    ]

    if aws.dry_run:
        plan = {
            "action": "collapse",
            "dry_run": True,
            "phase": phase,
            "stack": stack,
            "daplab_project": identity.project,
            "billing_tag1": identity.owner,
            "account_id": identity.account_id,
            "region": aws.region,
            "recorded_instance_id": state.get("instance_id"),
            "recorded_security_group_id": state.get("security_group_id"),
            "recorded_key_name": state.get("key_name"),
            "recorded_bucket": state.get("bucket"),
            "recorded_parallel_stacks": child_stacks,
            "keep_bucket": keep_bucket,
            "ownership_check": "Live collapse deletes only resources with matching AWS ownership tags.",
            "remove_local_site": not keep_local_site,
            "remove_state_file": str(spath),
        }
        print(json.dumps(plan, indent=2))
        return plan

    caller = require_caller_owner(aws, identity)
    verify_state_target(state, region=aws.region, phase=phase)
    collapsed_children: list[str] = []
    remaining_children: list[str] = []
    if _recurse_children and child_stacks:
        for child in child_stacks:
            child_res = collapse(
                aws=aws,
                identity=identity,
                stack=child,
                phase=phase,
                keep_bucket=True,
                keep_local_site=True,
                board=board,
                runs_dir=runs_dir,
                _recurse_children=False,
            )
            if child_res.get("collapsed", True):
                collapsed_children.append(child)
            else:
                remaining_children.append(child)
    discovered = discover_stack_resources(aws, stack, state, identity, phase=phase)
    instance_ids = [i["instance_id"] for i in discovered["instances"]]
    if instance_ids:
        aws.call_text(["ec2", "terminate-instances", "--instance-ids", *instance_ids])
        aws.call_text(["ec2", "wait", "instance-terminated", "--instance-ids", *instance_ids])

    # Refresh volumes after instance termination in case any tagged volume remained available
    vol_resp = aws.call_json(
        [
            "ec2",
            "describe-volumes",
            "--filters",
            *ownership_filters(stack, identity, phase=phase),
        ]
    )
    volume_ids = [str(v["VolumeId"]) for v in (vol_resp.get("Volumes") or []) if v.get("VolumeId")]
    deleted_volumes: list[str] = []
    remaining_volumes: list[str] = []
    for vid in volume_ids:
        if aws.call_text(["ec2", "delete-volume", "--volume-id", vid], check=False).returncode == 0:
            deleted_volumes.append(vid)
        else:
            remaining_volumes.append(vid)

    deleted_sgs: list[str] = []
    remaining_sgs: list[str] = []
    for sg_id in discovered["security_groups"]:
        if aws.call_text(["ec2", "delete-security-group", "--group-id", sg_id], check=False).returncode == 0:
            deleted_sgs.append(sg_id)
        else:
            remaining_sgs.append(sg_id)

    key_names = discovered["key_pairs"]
    deleted_keys: list[str] = []
    remaining_keys: list[str] = []
    for kname in key_names:
        if aws.call_text(["ec2", "delete-key-pair", "--key-name", kname], check=False).returncode == 0:
            deleted_keys.append(kname)
        else:
            remaining_keys.append(kname)

    candidate_buckets = discovered.get("buckets") or ([discovered["bucket"]] if discovered.get("bucket") else [])
    unverified_buckets = list(discovered.get("unverified_buckets") or [])
    unverified_resources = list(discovered.get("unverified_resources") or [])
    wrong_region_buckets = list(discovered.get("wrong_region_buckets") or [])
    bucket_discovery_error = str(discovered.get("bucket_discovery_error") or "")
    deleted_buckets: list[str] = []
    remaining_buckets: list[str] = list(candidate_buckets) if keep_bucket else []
    if not keep_bucket:
        for b_name in candidate_buckets:
            if _empty_and_delete_bucket(aws, b_name, identity, stack=stack, phase=phase):
                deleted_buckets.append(b_name)
            else:
                remaining_buckets.append(b_name)
    for unresolved in [
        *unverified_buckets,
        *(item["bucket"] for item in wrong_region_buckets),
    ]:
        if unresolved not in remaining_buckets:
            remaining_buckets.append(unresolved)
    deleted_bucket = deleted_buckets[0] if deleted_buckets else None
    remaining_bucket = remaining_buckets[0] if remaining_buckets else ""

    has_remaining = bool(
        remaining_volumes
        or remaining_sgs
        or remaining_keys
        or remaining_children
        or unverified_resources
        or (remaining_buckets and not keep_bucket)
        or unverified_buckets
        or wrong_region_buckets
        or bucket_discovery_error
    )
    if has_remaining or remaining_buckets:
        updated = {
            **state,
            "phase": phase,
            "stack": stack,
            "daplab_project": identity.project,
            "billing_tag1": identity.owner,
            "region": aws.region,
            "account_id": caller["account_id"],
        }
        if remaining_children:
            updated["parallel_stacks"] = remaining_children
        else:
            updated.pop("parallel_stacks", None)
        unverified_types = {item["type"] for item in unverified_resources}
        updated["instance_id"] = (
            str(state.get("instance_id") or "")
            if "instance" in unverified_types
            else ""
        )
        updated["public_ip"] = ""
        updated["security_group_id"] = (
            str(state.get("security_group_id") or "")
            if "security_group" in unverified_types
            else (remaining_sgs[0] if remaining_sgs else "")
        )
        updated["key_name"] = (
            str(state.get("key_name") or "")
            if "key_pair" in unverified_types
            else (remaining_keys[0] if remaining_keys else "")
        )
        if not updated["key_name"]:
            kpath.unlink(missing_ok=True)
            updated["key_path"] = ""
        updated["bucket"] = remaining_bucket
        save_state(updated, runs_dir, stack)
    else:
        spath.unlink(missing_ok=True)
        kpath.unlink(missing_ok=True)

    if not keep_local_site and local_site.is_dir() and not local_site.is_symlink():
        shutil.rmtree(local_site)

    summary = {
        "action": "collapse",
        "phase": phase,
        "stack": stack,
        "daplab_project": identity.project,
        "billing_tag1": identity.owner,
        "account_id": identity.account_id,
        "region": aws.region,
        "collapsed": not has_remaining,
        "terminated_instances": instance_ids,
        "deleted_volumes": deleted_volumes,
        "deleted_security_groups": deleted_sgs,
        "deleted_key_pairs": deleted_keys,
        "deleted_bucket": deleted_bucket,
        "deleted_buckets": deleted_buckets,
        "collapsed_parallel_stacks": collapsed_children,
        "remaining_parallel_stacks": remaining_children,
        "remaining_volumes": remaining_volumes,
        "remaining_security_groups": remaining_sgs,
        "remaining_key_pairs": remaining_keys,
        "unverified_resources": unverified_resources,
        "remaining_bucket": remaining_bucket or None,
        "remaining_buckets": remaining_buckets,
        "unverified_buckets": unverified_buckets,
        "wrong_region_buckets": wrong_region_buckets,
        "bucket_discovery_error": bucket_discovery_error or None,
        "local_site_removed": not keep_local_site and not local_site.exists(),
        "state_file_removed": not spath.exists(),
        "ongoing_aws_cost": ("partial (see remaining resources)" if has_remaining else ("S3 storage only" if remaining_buckets else "$0.00/hr")),
    }
    print(
        f"{phase} stack {stack!r} collapsed in {aws.region}: "
        f"terminated {len(instance_ids)} instance(s), deleted {len(deleted_sgs)} SG(s), "
        f"bucket={deleted_bucket or '(kept/none)'}, ongoing AWS cost={summary['ongoing_aws_cost']}",
        flush=True,
    )
    return summary


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="aws_runner",
        description="Run on a fresh worker, deploy, inspect, and collapse DAPLab AWS leaderboard worker stacks.",
    )
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--daplab-project",
        required=True,
        help="Exact project tag registered in DAPLab AWS member info",
    )
    common.add_argument(
        "--owner",
        required=True,
        help="DAPLab AWS username or UNI used for billing-tag1",
    )
    common.add_argument(
        "--daplab-account-id",
        required=True,
        help="Expected 12-digit DAPLab shared AWS account ID",
    )
    common.add_argument(
        "--phase",
        choices=RUN_PHASES,
        default=DEFAULT_PHASE,
        help=f"AWS run phase tag ({'/'.join(RUN_PHASES)}; default: {DEFAULT_PHASE})",
    )
    common.add_argument("--stack", default=DEFAULT_STACK, help=f"AWS stack name (default: {DEFAULT_STACK})")
    common.add_argument(
        "--region",
        default=os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or DEFAULT_REGION,
        help=f"AWS region (default: $AWS_REGION or {DEFAULT_REGION})",
    )
    common.add_argument("--profile", default=os.environ.get("AWS_PROFILE", ""), help="Optional AWS CLI profile name")
    common.add_argument("--dry-run", action="store_true", help="Print the planned actions as JSON without calling AWS")

    sub = parser.add_subparsers(dest="command", required=True)

    run_p = sub.add_parser("run", parents=[common], help="Create a fresh AWS worker, run benchmarks, pull results, and remove the worker")
    run_p.add_argument("--instance-type", default=DEFAULT_INSTANCE_TYPE, help=f"EC2 instance type (default: {DEFAULT_INSTANCE_TYPE})")
    run_p.add_argument("--ami-id", default="", help="Explicit Ubuntu 24.04 x86_64 AMI ID (default: auto-resolve via SSM)")
    run_p.add_argument("--ssh-cidr", default="", help="Allowed inbound SSH IPv4 CIDR (default: auto-detect caller /32)")
    run_p.add_argument("--vpc-id", default="", help="Optional VPC ID for the security group")
    run_p.add_argument("--subnet-id", default="", help="Optional subnet ID for the EC2 instance")
    run_p.add_argument(
        "--spot",
        action="store_true",
        help="Launch as a one-time Spot instance when interruption and rerun are acceptable",
    )
    run_p.add_argument("--root-gb", type=int, default=DEFAULT_ROOT_GB, help=f"Root gp3 EBS size in GiB (default: {DEFAULT_ROOT_GB})")
    run_p.add_argument(
        "--data-gb",
        type=int,
        default=DEFAULT_DATA_GB,
        help=f"Dedicated gp3 XFS data volume size in GiB mounted at /mnt/nvme; 0 uses loopback fallback (default: {DEFAULT_DATA_GB})",
    )
    run_p.add_argument("--bucket", default="", help="Explicit S3 bucket name for hosting the assembled site")
    run_p.add_argument("--no-bucket", action="store_true", help="Do not create an S3 bucket (compute worker only)")
    run_p.add_argument("--public-site", action="store_true", help="Configure the S3 bucket for public static website hosting")
    run_p.add_argument("--machine", default="", help="Machine label recorded in benchmark results")
    run_p.add_argument("--preset", choices=("mini", "full"), default="mini", help="Macrobench preset (default: mini)")
    run_p.add_argument("--lane", choices=("all", "micro", "macro"), default="all", help="Benchmark lanes to run (default: all)")
    run_p.add_argument("--systems", default="", help="Space- or comma-separated systems to benchmark")
    run_p.add_argument("--scales", default="", help="Space- or comma-separated warehouse scales of the micro lane (default: all)")
    run_p.add_argument("--verbs", default="", help="Comma-separated branch operations of the micro lane (default: all)")
    run_p.add_argument("--axes", default="", help="Comma-separated condition axes of the micro lane (default: all)")
    run_p.add_argument("--macro-mode", choices=tuple(aws_worker.MACRO_MODES), default="simulation",
                       help="Macro campaigns to run: simulation (default), native-only, or both")
    run_p.add_argument("--micro-deadline-min", type=float, default=None, help="Deadline in minutes of one micro run (default: 180)")
    run_p.add_argument("--macro-deadline-min", type=float, default=None,
                       help="Deadline in minutes of one macro workflow (default: the preset's)")
    run_p.add_argument("--resume", action="store_true",
                       help="Skip steps whose valid record from the same sources this controller already holds")
    run_p.add_argument("--engine-commit", default="", help="Run this engine Git SHA only on the worker; retain PR artifacts without publication")
    run_p.add_argument("--client-location", default="", help="Non-empty hosted-system opt-in; this value is not stored in benchmark records")
    run_p.add_argument("--batch-deadline-min", type=float, default=300.0, help="Batch wall-clock timeout in minutes")
    run_p.add_argument("--max-parallel", type=int, default=1,
                       help="Maximum concurrent EC2 workers when multiple systems are selected (default: 1)")
    run_p.add_argument("--profile-mode", choices=("economic", "paper"), default="economic", help="Execution profile: 'economic' (default 1-VM sequential) or 'paper'")
    run_p.add_argument("--no-deploy-site", action="store_true", help="Build .site/alpha locally without syncing to S3")

    dep = sub.add_parser("deploy-site", parents=[common], help="Assemble and publish the standalone leaderboard archive")
    dep.add_argument("--bucket", default="", help="Override target S3 bucket name")
    dep.add_argument("--ssh-cidr", default="", help="Temporary frontend SSH IPv4 CIDR (default: auto-detect caller /32)")

    sub.add_parser("status", parents=[common], help="Inspect active AWS resources and local state for a stack")

    for alias in ("collapse", "down", "destroy", "teardown"):
        col = sub.add_parser(
            alias,
            parents=[common],
            help="Completely tear down the EC2 worker, volumes, SG, key pair, S3 bucket, and local state",
        )
        col.add_argument("--keep-bucket", action="store_true", help="Keep the S3 bucket while collapsing all compute/network resources")
        col.add_argument("--keep-local-site", action="store_true", help="Keep leaderboard/.site/alpha on local disk")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    aws = AwsCli(region=args.region, profile=args.profile, dry_run=args.dry_run)
    try:
        identity = DaplabIdentity(
            args.daplab_project,
            args.owner,
            args.daplab_account_id,
        )
        if args.command == "run":
            validate_engine_override(args.engine_commit, args.systems, args.client_location)
            validate_selection(args.scales, args.verbs, args.axes, args.macro_mode, args.micro_deadline_min,
                               args.macro_deadline_min, args.batch_deadline_min, args.resume, args.engine_commit)
            board = RUNS / "pr-results" / args.engine_commit if args.engine_commit else BOARD
            if args.engine_commit and not args.dry_run and board.exists():
                shutil.rmtree(board)
            return run_parallel(
                aws=aws,
                identity=identity,
                stack=args.stack,
                phase=args.phase,
                instance_type=args.instance_type,
                ami_id=args.ami_id,
                ssh_cidr=args.ssh_cidr,
                vpc_id=args.vpc_id,
                subnet_id=args.subnet_id,
                spot=args.spot,
                root_gb=args.root_gb,
                data_gb=args.data_gb,
                bucket=args.bucket,
                no_bucket=args.no_bucket,
                public_site=args.public_site,
                machine=args.machine,
                preset=args.preset,
                lane=args.lane,
                systems=args.systems,
                scales=args.scales,
                verbs=args.verbs,
                axes=args.axes,
                macro_mode=args.macro_mode,
                micro_deadline_min=args.micro_deadline_min,
                macro_deadline_min=args.macro_deadline_min,
                resume=args.resume,
                engine_commit=args.engine_commit,
                client_location=args.client_location,
                batch_deadline_min=args.batch_deadline_min,
                profile_mode=args.profile_mode,
                max_parallel=args.max_parallel,
                deploy_site_after=not args.no_deploy_site and not args.engine_commit,
                board=board,
            )
        if args.command == "deploy-site":
            deploy_site(
                aws=aws,
                identity=identity,
                stack=args.stack,
                phase=args.phase,
                bucket=args.bucket,
            )
            publish_frontend(
                aws=aws,
                identity=identity,
                ssh_cidr=args.ssh_cidr,
            )
            return 0
        if args.command == "status":
            status(aws=aws, identity=identity, stack=args.stack, phase=args.phase)
            return 0
        if args.command in ("collapse", "down", "destroy", "teardown"):
            res = collapse(
                aws=aws,
                identity=identity,
                stack=args.stack,
                phase=args.phase,
                keep_bucket=args.keep_bucket,
                keep_local_site=args.keep_local_site,
            )
            return 0 if res.get("collapsed", True) else 1
    except AwsError as exc:
        print(f"aws_runner: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
