"""Queue both alpha lanes for new engine PR revisions without importing PR code."""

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
STATE = RUNS / "alpha_pr_seen.json"
PENDING = RUNS / "alpha_pr_pending.json"
CONTEXT = "alpha / microbench + mini macrobench"
TRUSTED_AUTHORS = {"OWNER", "MEMBER", "COLLABORATOR"}
SYSTEM_PATH = re.compile(r"^dblib/systems/([a-z][a-z0-9_]*)/")


@dataclass(frozen=True)
class Campaign:
    number: int
    sha: str
    systems: tuple[str, ...]

    @property
    def machine(self) -> str:
        return f"aws-alpha-t3a.xlarge-pr{self.number}-{self.sha[:12]}"


class GitHub:
    def __init__(self) -> None:
        item_name = os.environ["BITWARDEN_GITHUB_ITEM"]
        result = subprocess.run(
            ["bw-session-exec", "get", "item", item_name], capture_output=True, text=True,
        )
        if result.returncode:
            raise RuntimeError(f"Bitwarden automation failed: {result.stderr.strip()}")
        item = json.loads(result.stdout)
        token = next(field["value"] for field in item["fields"] if field["name"] == "token")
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

    def status(self, sha: str, state: str, description: str) -> None:
        self.api(f"statuses/{sha}", {
            "state": state, "context": CONTEXT, "description": description,
            "target_url": f"https://github.com/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}",
        })


def approved(pr: dict) -> bool:
    return pr["author_association"] in TRUSTED_AUTHORS or any(
        label["name"] == "alpha-benchmark" for label in pr["labels"]
    )


def changed_systems(files: list[dict]) -> tuple[str, ...]:
    packages = {
        match[1] for file in files if file["status"] != "removed"
        if (match := SYSTEM_PATH.match(file["filename"]))
    }
    # Shared engine changes receive a Dolt smoke run instead of an unbounded full-system sweep.
    return tuple(sorted(packages)) or ("dolt_mysql",)


def candidate(pr: dict, github: GitHub) -> Campaign:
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
    return Campaign(pr["number"], sha, systems)


def save(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, indent=2) + "\n")
    temporary.replace(path)


def select(github: GitHub, output: Path, number: int | None = None) -> Campaign | None:
    prs = github.api("pulls?state=open&sort=created&direction=asc&per_page=100", pages=True)
    if not STATE.exists():
        save(STATE, {str(pr["number"]): pr["head"]["sha"] for pr in prs})
        print("Recorded existing PR heads. New PRs and new revisions will queue both lanes.")
        if number is None:
            return None
    seen = json.loads(STATE.read_text())
    for pr in prs:
        if number is not None and pr["number"] != number:
            continue
        if number is None and seen.get(str(pr["number"])) == pr["head"]["sha"]:
            continue
        if number is None and not approved(pr):
            continue
        try:
            campaign = candidate(pr, github)
        except ValueError as error:
            github.status(pr["head"]["sha"], "error", str(error)[:140])
            seen[str(pr["number"])] = pr["head"]["sha"]
            save(STATE, seen)
            print(f"PR #{pr['number']}: {error}")
            continue
        github.status(campaign.sha, "pending", "Queued: microbench and all six mini macrobench workflows")
        save(PENDING, asdict(campaign))
        with output.open("a") as handle:
            handle.write(f"number={campaign.number}\nsha={campaign.sha}\nsystems={','.join(campaign.systems)}\nmachine={campaign.machine}\n")
        print(f"PR #{campaign.number} at {campaign.sha}: both lanes on {', '.join(campaign.systems)}")
        return campaign
    if number is not None:
        raise ValueError(f"open, runnable engine PR #{number} was not found")
    print("No new approved engine PR revisions.")
    return None


def finish(github: GitHub, outcome: str) -> None:
    pending = json.loads(PENDING.read_text())
    success = outcome == "success"
    github.status(pending["sha"], "success" if success else "failure",
                  "Both benchmark lanes passed" if success else "Benchmark campaign failed; inspect both lanes in Actions")
    seen = json.loads(STATE.read_text())
    seen[str(pending["number"])] = pending["sha"]
    save(STATE, seen)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["select", "finish"])
    parser.add_argument("--output", type=Path)
    parser.add_argument("--pr", type=int)
    parser.add_argument("--outcome", choices=["success", "failure", "cancelled", "skipped"])
    args = parser.parse_args()
    if args.action == "select" and args.output is None:
        parser.error("select requires --output")
    if args.action == "finish" and args.outcome is None:
        parser.error("finish requires --outcome")
    try:
        github = GitHub()
        if args.action == "select":
            select(github, args.output, args.pr)
        else:
            finish(github, args.outcome)
    except (KeyError, StopIteration, ValueError, RuntimeError) as error:
        print(f"engine PR automation failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
