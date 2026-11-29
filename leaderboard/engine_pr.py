"""Queue both benchmark lanes for one requested engine PR without importing PR code."""

from __future__ import annotations

import argparse
import base64
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import re
import subprocess
import sys


ENGINE = "branch-bench/BranchBench2"
RUNS = Path(__file__).resolve().parent / ".runs"
PENDING = RUNS / "alpha_pr_pending.json"
CONTEXT = "alpha / microbench + mini macrobench"
TIER_SETTINGS: dict[str, tuple[str, str, str]] = {
    "alpha": ("t3a.xlarge", CONTEXT, "Queued: microbench and all six mini macrobench workflows"),
    "prod": ("c8i.4xlarge", "prod / microbench + full macrobench", "Queued: microbench and all six full macrobench workflows"),
}
SYSTEM_PATH = re.compile(r"^dblib/systems/([a-z][a-z0-9_]*)/")


def tier_config(tier: str) -> tuple[str, str, str]:
    if tier not in TIER_SETTINGS:
        raise ValueError(f"tier must be 'alpha' or 'prod', not {tier!r}")
    return TIER_SETTINGS[tier]


@dataclass(frozen=True)
class Campaign:
    number: int
    sha: str
    systems: tuple[str, ...]
    tier: str = "alpha"

    @property
    def machine(self) -> str:
        instance_type, _, _ = tier_config(self.tier)
        return f"aws-{self.tier}-{instance_type}-pr{self.number}-{self.sha[:12]}"


class GitHub:
    def __init__(self) -> None:
        token = os.environ.get("ENGINE_GITHUB_TOKEN")
        if not token:
            raise RuntimeError("ENGINE_GITHUB_TOKEN is not set; it reads engine pull requests and writes commit statuses")
        self.env = {**os.environ, "GH_TOKEN": token}

    def api(self, path: str, payload: dict | None = None, *, pages: bool = False) -> dict | list:
        command = ["gh", "api", f"repos/{ENGINE}/{path}"]
        if pages:
            command += ["--paginate", "--slurp"]
        if payload is not None:
            command += ["--method", "POST", "--input", "-"]
        result = subprocess.run(
            command, input=json.dumps(payload) if payload is not None else None,
            capture_output=True, text=True, env=self.env,
        )
        if result.returncode:
            if "HTTP 404" in result.stderr:
                raise ValueError(f"Engine resource not found: {path}")
            raise RuntimeError(f"GitHub API failed: {result.stderr.strip()}")
        data = json.loads(result.stdout)
        return [item for page in data for item in page] if pages else data

    def status(self, sha: str, state: str, description: str, *, context: str = CONTEXT) -> None:
        self.api(f"statuses/{sha}", {
            "state": state, "context": context, "description": description,
            "target_url": f"https://github.com/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}",
        })


def changed_systems(files: list[dict]) -> tuple[str, ...]:
    packages = {
        match[1] for file in files if file["status"] != "removed"
        if (match := SYSTEM_PATH.match(file["filename"]))
    }
    # Shared engine changes receive a Dolt run instead of an unbounded full-system sweep.
    return tuple(sorted(packages)) or ("dolt_mysql",)


def candidate(pr: dict, github: GitHub, tier: str = "alpha") -> Campaign:
    tier_config(tier)
    sha = pr["head"]["sha"]
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("PR head must be one full Git SHA")
    files = github.api(f"pulls/{pr['number']}/files?per_page=100", pages=True)
    systems = changed_systems(files)
    for system in systems:
        entry = github.api(f"contents/dblib/systems/{system}/system.json?ref={sha}")
        if not isinstance(entry, dict) or not isinstance(entry.get("content"), str):
            raise ValueError(f"{system} has no readable system.json manifest")
        meta = json.loads(base64.b64decode(entry["content"]))
        if not isinstance(meta, dict) or meta.get("hosted") != "no" or meta.get("credentials") != []:
            raise ValueError(f"{system} needs a reviewed credentialed run; PR workers receive no service secrets")
    return Campaign(pr["number"], sha, systems, tier=tier)


def save(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, indent=2) + "\n")
    temporary.replace(path)


def select(github: GitHub, output: Path, number: int, tier: str = "alpha") -> Campaign:
    """Queue the current head of the open engine PR that a maintainer named."""
    _, context, queued_msg = tier_config(tier)
    pr = github.api(f"pulls/{number}")
    if pr["state"] != "open":
        raise ValueError(f"engine PR #{number} is not open")
    try:
        campaign = candidate(pr, github, tier=tier)
    except ValueError as error:
        github.status(pr["head"]["sha"], "error", str(error)[:140], context=context)
        raise
    github.status(campaign.sha, "pending", queued_msg, context=context)
    save(PENDING, asdict(campaign))
    with output.open("a") as handle:
        handle.write(f"number={campaign.number}\nsha={campaign.sha}\nsystems={','.join(campaign.systems)}\nmachine={campaign.machine}\n")
    print(f"PR #{campaign.number} at {campaign.sha} ({campaign.tier}): both lanes on {', '.join(campaign.systems)}")
    return campaign


def finish(github: GitHub, outcome: str) -> None:
    pending = json.loads(PENDING.read_text())
    _, context, _ = tier_config(str(pending.get("tier") or "alpha"))
    success = outcome == "success"
    github.status(
        pending["sha"],
        "success" if success else "failure",
        "Both benchmark lanes passed" if success else "Benchmark campaign failed; inspect both lanes in Actions",
        context=context,
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["select", "finish"])
    parser.add_argument("--output", type=Path)
    parser.add_argument("--pr", type=int)
    parser.add_argument("--tier", choices=sorted(TIER_SETTINGS), default="alpha")
    parser.add_argument("--outcome", choices=["success", "failure", "cancelled", "skipped"])
    args = parser.parse_args()
    if args.action == "select" and (args.output is None or args.pr is None):
        parser.error("select requires --output and --pr")
    if args.action == "finish" and args.outcome is None:
        parser.error("finish requires --outcome")
    try:
        github = GitHub()
        if args.action == "select":
            select(github, args.output, args.pr, tier=args.tier)
        else:
            finish(github, args.outcome)
    except (KeyError, ValueError, RuntimeError) as error:
        print(f"engine PR automation failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
