# BranchBench2-Leaderboard

The BranchBench leaderboard application owns benchmark campaigns, server scripts, system metadata, validation, publication, AWS workers, and the static site. Concrete database adapters and reusable connectors live in the engine, not this repository. The benchmark engine (the `db-fork` distribution, built from the BranchBench2 repository) is pinned to one Git revision in `pyproject.toml` and `uv.lock`.

Maintainers merge at most one benchmark submission at a time. There is no local, workflow, S3, or lease lock.

- [Database developer guide](leaderboard/README.md): implement engine support first, then register a published engine revision here.
- [Technical architecture](leaderboard/architecture.html): the pipeline, the run lifecycle and the engine seam.
- [Hardware requirements](leaderboard/requirements/README.md): the official compute profile.
- [Alpha submission run](leaderboard/README.md#alpha-submission-run): merge one system submission, then run its smoke benchmark from the maintainer's machine.

```bash
uv sync --frozen                                           # installs the pinned engine
uv run python -m leaderboard.run dolt --machine dev-box    # one microbenchmark run
uv run python -m pytest && node leaderboard/test_page.cjs  # the verification suite
```

## Alpha frontend deployment

Every push to `main`, or a manual dispatch, builds the alpha static site on the dedicated `branchbench-alpha-frontend` runner and updates the frontend code in `/var/www/html`. It preserves runtime benchmark data published by the local alpha command. The EC2 instance must already run a repository-scoped Actions runner, nginx, uv, and Node, and the runner user must own `/var/www/html`.

The workflow does not run benchmarks or create AWS resources. The local alpha command archives its generated site in private S3, temporarily permits SSH from the maintainer's public IPv4 address, publishes only `data.js`, `macro-data.js`, and raw JSON to the frontend, and removes the SSH rule. The frontend stores no AWS credentials. Its `actions` account authorizes the maintainer's public key as instance configuration, outside this repository.

### Current alpha servers

Verified on 2026-10-28 in AWS account `920736616554`, region `us-east-1`:

| Role | Lifecycle | Current AWS resource | Runs here |
| --- | --- | --- | --- |
| Alpha frontend | Persistent | `db-forking-ik2619-alpha-frontend`, `i-077bb52c9ac2e416d`, `t3a.micro`, `us-east-1a` | nginx, the static leaderboard, and the repository-scoped GitHub Actions runner |
| Alpha benchmark runner | One temporary instance per run | No instance while idle. `aws_alpha.sh run` creates a `t3a.xlarge` and terminates it after publication. | The selected self-hosted database process and the benchmark client |

The current frontend URL is <http://3.81.208.78/>. Security group `sg-0878f6c2a2814288a` permits public HTTP on port 80 and has no permanent SSH rule. The instance has no IAM profile and no Elastic IP, so its public IP can change after a stop and start.
