# BranchBench Database Developer Guide

This document explains how to integrate a database system into the BranchBench leaderboard and verify it locally before submitting a pull request. For the technical architecture of the local runner and official cloud VM infrastructure, see [`architecture.html`](architecture.html).

---

## Two Repositories

- **The engine (`BranchBench2`, installed as `db-fork`)** owns the abstract API, concrete adapters in `dblib/<system>.py`, connectors in `dblib/connectors/<system>.py`, and reusable connector loading in `dblib/connector.py`. It also owns workloads, measurement, result collection, and standalone benchmark commands. It does not depend on this repository.
- **This repository (`BranchBench2-Leaderboard`)** owns campaigns, server scripts, system metadata, recovery journals, validation, publication, the website, and AWS orchestration. It imports the engine integrations without copying them.

`pyproject.toml` and `uv.lock` pin one published engine Git revision. Every result records that revision. Benchmark runs reject an editable or local-path engine installation.

## Submit engine support first

Add the adapter, connector, registration, and tests in an engine PR. Follow the [engine contribution guide](https://github.com/branch-bench/BranchBench2/blob/main/CONTRIBUTING.md). Verify the standalone CLI without a leaderboard checkout. The runtime still accepts `PreparedTarget`, so the same execution code serves the CLI and this application.

After maintainers publish the engine commit, open a leaderboard PR that updates the engine pin and lockfile. Add metadata and server scripts for the same system key. A system is runnable only when its metadata is valid and the installed engine has a registered connector. Tiger remains metadata-only.

## Register a Database System (`leaderboard/systems/<system>/`)

Use a key matching `^[a-z][a-z0-9_]*$`. Submit code and metadata, not workstation timing JSON. Generated evidence stays at `leaderboard/<system>/results/`, `leaderboard/<system>/macro/`, and `leaderboard/<system>/verbs/`.

```text
leaderboard/systems/<system>/
├── system.json      # Display identity, hosting mode, tags and credential names
├── README.md        # Server setup and environment variables
├── install          # Optional server installation or verification
├── start            # Required for a self-hosted server
├── check            # Required readiness check for a self-hosted server
└── stop             # Required server stop for a self-hosted server
```

Do not add `adapter.py` or `connector.py` here. Those implementations belong in the engine. The local run page generates the two-repository contribution steps.

### Step 1: Create `leaderboard/systems/<system>/system.json`

Every system folder requires a `system.json` manifest matching the validator contract:

```json
{
  "system": "AcmeDB",
  "proprietary": "no",
  "hosted": "no",
  "tuned": "no",
  "tags": ["SQL", "Postgres protocol", "Copy-on-write branches"],
  "requirements": "AcmeDB and psql (libpq) on PATH.",
  "credentials": []
}
```

- `system`: Human-readable display name shown on the leaderboard.
- `proprietary`: `"yes"` or `"no"`.
- `hosted`: `"no"` for self-hosted servers managed via local lifecycle scripts, or `"yes"` for managed cloud services accessed over the network.
- `tuned`: `"yes"` or `"no"`.
- `tags`: Capability and architecture tags used by the leaderboard's **Capabilities** filter.
- `requirements`: One printable line that lists the local tools needed to run the integration.
- `credentials`: Public environment variable names required by a hosted service. Use an empty list for self-hosted systems. The manifest never stores secret values.

### Step 2: Create Lifecycle Scripts (`install`, `start`, `check`, `stop`)

Self-hosted systems (`"hosted": "no"`) must provide executable lifecycle scripts (`chmod +x leaderboard/systems/<system>/{start,check,stop}` and optional `install`):

1. `install`: Optional script that installs or verifies the database binary locally before `start`.
2. `start`: Launches the database server bound to `127.0.0.1` on its local port and writes the server PID to `leaderboard/.runs/<system>.pid`. Must be idempotent if already running.
3. `check`: Verifies that the PID in `leaderboard/.runs/<system>.pid` is alive and the port answers as the expected database engine, exiting `0` only when ready to accept SQL.
4. `stop`: Stops only the process recorded in `leaderboard/.runs/<system>.pid` and removes the PID file once the process has exited.

See `leaderboard/systems/dolt/` (`Doltgres`), `leaderboard/systems/dolt_mysql/` (`Dolt`), `leaderboard/systems/matrixone/`, `leaderboard/systems/seekdb/`, or `leaderboard/systems/file_copy/` for working reference scripts.

### Step 3: Pin and verify the published engine

Update the immutable engine Git revision in `pyproject.toml` and regenerate `uv.lock`. The commit must be downloadable from the engine repository. Run `uv sync --frozen` before checking discovery or starting a benchmark.

The engine connector supplies `scope()`, `provision()`, `load()`, `prepare_target()`, `delete()`, `exists()`, and `version()`. Hosted providers also implement `preflight()`. Its `PreparedTarget` factory opens an independent adapter instance for each worker.

The leaderboard invokes those operations and owns the run lifetime. For macrobench and verb scaling, the parent writes a recovery journal before it launches a child process. The parent attempts cleanup after the child exits, including after a crash. Cleanup failures retain the journal and prevent a verified publication.

File-copy PostgreSQL uses the same recovery-file location in the parent and child. Its engine connector restores the server's previous `file_copy_method`. The leaderboard supplies the recovery directory.

### Step 4: Submit the leaderboard registration

Verify the selected system and local site with the commands below. Submit the pin, metadata, scripts, and setup notes in one leaderboard PR.

A maintainer merge that changes exactly one self-hosted system can trigger alpha benchmarking after controller setup. An engine merge alone does not trigger this workflow. For a pin-only update, maintainers manually dispatch the workflow with the system key. Hosted systems require a separate configured run.

---

## Quick start

Run all commands from the repository root (`/path/to/BranchBench2-Leaderboard`):

### 1. Install Dependencies

```bash
uv sync --frozen
```

The first sync builds the pinned benchmark engine from its Git revision, so it needs `git` and network access; the engine compiles its protobuf modules during that build.

### 2. Run a Single Database Benchmark Locally

Run the microbenchmark suite. It starts the server through `leaderboard/systems/<system>/{install,start,check,stop}`, runs 3 tries of all 8 operations, stops the server, and writes `leaderboard/<system>/results/<YYYYMMDD>/<machine>.json`:

```bash
uv run python -m leaderboard.run dolt --machine dev-box
```

Run the macrobenchmark agent workflow suite (`--preset mini` for local verification or `--preset full` for full scale):

```bash
uv run python -m leaderboard.run_macro dolt --preset mini --machine dev-box
```

### 3. Build and Serve the Local Leaderboard UI

Assemble the local site into `leaderboard/.site/local/` and start the development server on `http://127.0.0.1:8000`:

```bash
uv run python -m leaderboard.site --phase local
uv run python -m leaderboard.serve --phase local --port 8000
```

- Open `http://127.0.0.1:8000/` to inspect the leaderboard.
- Open `http://127.0.0.1:8000/run.html` to use the interactive benchmark wizard or generate the engine-first contribution steps.
- Open `http://127.0.0.1:8000/architecture.html` for the technical architecture of local vs. cloud runs.

### 4. Run the Verification Suite

Before opening a pull request, verify that all Python unit tests and page regression checks pass:

```bash
uv run python -m pytest
node leaderboard/test_page.cjs
```

The leaderboard unit tests use fake databases and mocked cloud calls. They do not prove live server compatibility. Provider-specific tests live with the engine. Read their prerequisites before running any live test.

---

## Hosted connectors

Managed cloud database folders (`"hosted": "yes"`, such as `leaderboard/systems/neon/`, `leaderboard/systems/xata/`, and `leaderboard/systems/tiger/`) represent remote serverless or cloud-hosted services:

- Hosted connectors do **not** use local `install`, `start`, `check`, or `stop` scripts.
- `leaderboard/systems/neon/system.json` declares `NEON_API_KEY_ORG`. `leaderboard/systems/xata/system.json` declares `XATA_API_KEY` and `XATA_ORGANIZATION_ID`. Their connectors read those variables at runtime, run `preflight()` before creating a project, require `--client-location <location>` for microbench, and record `region` and measured SQL `rtt_ms`.
- If a hosted system has no engine connector yet (such as Tiger) or has no result file on disk, illustrative reference rows are supplied in `--phase local` by `leaderboard/mock.py` (never included in `--phase prod`).

### Environment variables

A connector declares the prefixes of the variables its scripts and adapter read (`Connector.environment`, such as `("DOLT_",)`). A child process or lifecycle script receives only `HOME`, `LANG`, `LOGNAME`, `PATH`, `SHELL`, `TMPDIR`, `TZ` and `USER`, the engine's `MACRO_SPILL_ROWS`, the locale `LC_*`, libpq `PG*` and leaderboard `DBFORK_*` settings, the credentials its `system.json` declares, and the variables under its declared prefixes. Nothing else of the parent's environment is forwarded (`leaderboard.connector.child_environment`). Credentials and settings are plain process environment variables; nothing reads a `.env` file. Each `leaderboard/systems/<system>/README.md` lists that system's variables.

### What each adapter supports

| System | branch | commit/diff/log | merge | rebase/revert | reset | delete | commit refs | multi-branch exec | exec_async |
|---------|--------|-----------------|-------|---------------|-------|--------|-------------|-------------------|------------|
| `dolt`, `dolt_mysql` | yes | yes | yes | yes | yes | yes | yes | yes | yes |
| `neon` | yes | yes (LSN + log table) | yes (SQL three-way over postgres_fdw) | yes | yes (restore to LSN) | yes | yes | per-ref fallback | yes |
| `xata` | yes | | | | | yes | | | yes |
| `seekdb` | yes | yes (SCN snapshots) | yes (SQL three-way) | yes | yes | yes | yes | yes | yes |
| `matrixone` | yes | yes (snapshots) | yes (DATA BRANCH MERGE) | yes | yes (diff-driven) | yes | yes | yes | yes |
| `file_copy` | yes (CREATE DATABASE clone) | yes (clone per commit + log table) | yes (SQL three-way over postgres_fdw) | yes | yes (drop + clone from the snapshot) | yes | yes | yes (postgres_fdw) | yes |
| `chronos` | yes (interval fork, metadata only) | yes (checkpoint + log table) | yes (three-way over Chronos diffs) | yes | yes (diff-driven) | yes (deferred while children live) | yes (checkpoints) | yes (interval views) | |

---

## Running on AWS (Economic 1-VM Model & Collapsible `alpha` Phase)

The site assembler (`python -m leaderboard.site`) and local preview server (`python -m leaderboard.serve`) support three isolated website phases under `leaderboard/.site/<phase>`:

- **`local`** (`--phase local`): Local developer preview (`leaderboard/.site/local`). Includes all validated micro and macro results on disk, illustrative mock rows (`leaderboard/mock.py`), the macOS Terminal launcher (`run.html`) and `architecture.html`.
- **`alpha`** (`--phase alpha`): DAPLab AWS development and staging phase (`leaderboard/.site/alpha`). Includes all validated real micro and macro runs on disk (including `mini` smoke campaigns without requiring `publish.json`), `architecture.html` and all raw records, while excluding mock rows and the macOS-only `run.html` wizard.
- **`prod`** (`--phase prod`, default): Official production release (`leaderboard/.site/prod`). Publishes only the records listed in `leaderboard/publish.json` (`full` macro campaigns and comparable micro results), with `architecture.html`, and no mock rows or wizard.

### Collapsible DAPLab AWS Deployment (`alpha` Phase)

Use `./leaderboard/aws_alpha.sh` (`python -m leaderboard.aws_alpha`) to create a fresh worker for each alpha run, deploy the site, inspect resources, and collapse the environment. Every AWS resource receives the exact registered `project` tag and the operator's `billing-tag1`. Internal ownership tags remain `Project=BranchBenchLeaderboard`, `Phase=alpha`, and `Stack=branchbench-alpha`.

The CLI requires `--daplab-project`, `--owner`, and `--daplab-account-id` on every command. The account ID is the expected 12-digit shared DAPLab AWS account ID. It is not a secret. Every live command verifies both the account ID and the IAM username before it inspects or changes resources. The alpha phase is fixed to `us-east-1`.

The CLI names AWS resources as `{project}-{owner}-{purpose}`. Authentication remains operator-local. The CLI uses the standard AWS CLI credential chain. It does not call a password manager or store AWS credentials. Load approved credentials into the AWS CLI environment before using this command. Never put credentials in this repository.

The alpha compute size is fixed at one `t3a.xlarge` with 4 vCPUs and 16 GiB of memory. It defaults to On-Demand capacity and a 64 GiB encrypted `gp3` root volume. T3 CPU credits use `standard` mode to prevent surplus credit charges. Non-NVMe instances use a 40 GiB XFS loopback data mount. This profile is for smoke testing one database at a time. Its burstable CPU and loopback storage make its timings ineligible for production ranking. Use `--spot` only when interruption and rerun are acceptable. Add per-database instance selection later in the production launcher, with separate ranking cohorts for different hardware.

```bash
DAPLAB_PROJECT='registered-project-tag'
DAPLAB_OWNER='your-uni'
DAPLAB_ACCOUNT_ID='replace-with-12-digit-account-id'

# 1. Review the low-cost plan without contacting AWS
./leaderboard/aws_alpha.sh run --daplab-project "$DAPLAB_PROJECT" --owner "$DAPLAB_OWNER" --daplab-account-id "$DAPLAB_ACCOUNT_ID" --dry-run --ssh-cidr 203.0.113.10/32

# 2. Create a worker, run the smallest smoke test, keep the private S3 site, and remove compute
./leaderboard/aws_alpha.sh run --daplab-project "$DAPLAB_PROJECT" --owner "$DAPLAB_OWNER" --daplab-account-id "$DAPLAB_ACCOUNT_ID" --preset mini --lane micro --systems dolt_mysql

# 3. Preview the retained local alpha site
uv run --frozen python -m leaderboard.serve --phase alpha
```

Each run restores earlier raw records from the owned S3 bucket before benchmarking. The run archives the updated alpha site in S3, then pushes its generated data to the frontend over temporary SSH access. The frontend must authorize the controller's public key through the `ALPHA_FRONTEND_SSH_PUBLIC_KEY` repository variable. The run then terminates the worker, deletes its security group and key pair, and keeps the bucket. Run `status`, `deploy-site`, and `collapse` with the same project, owner, and account ID. A full `collapse` also deletes the bucket. `--keep-bucket` retains S3, and `--keep-local-site` retains `leaderboard/.site/alpha`.

If artifact download fails, the command retains the worker and state instead of deleting the only artifact copy. The worker's dead-man shutdown remains armed. Recover the artifacts promptly before EC2 terminates the worker. A second `run` never reuses that worker.

### Maintainer-merge trigger

The [alpha workflow](../.github/workflows/alpha-benchmark.yml) runs after a maintainer merges a system pull request into `main`. Direct pushes, opened pull requests, updated pull requests, and closed unmerged pull requests do not start it.

Each automatic submission must change exactly one self-hosted system under `leaderboard/systems/<system>/`. Its connector must exist in the pinned engine revision. Shared-only changes and engine-pin-only changes do not select a benchmark. Use manual workflow dispatch for a pin-only update. Hosted systems need a separate, explicitly configured run.

The workflow checks out the latest `main`, installs its frozen engine dependency, selects the submitted system from the merged pull request, and runs the `mini` alpha campaign. Maintainers merge at most one benchmark submission at a time. There is no local, workflow, S3, or lease lock. Each run creates one fresh EC2 worker.

The run restores previous validated records, publishes the private S3 site, and removes compute. The final cleanup also runs after failure or cancellation. The EC2 shutdown timer remains the fallback when the controller is unavailable.

Unlike a manual run, the final cleanup removes a worker after an artifact-download failure. Rerun that campaign if recovery failed.

The controller does not run benchmarks itself. Use a dedicated, owner-controlled GitHub Actions runner with the `branchbench-controller` label. Install a current Actions runner, Python 3.13 or newer, `uv`, AWS CLI, SSH, and rsync.

Restrict this runner to trusted `main` workflows. Do not run pull-request code on a controller that has the owner's AWS access. A runner label routes jobs but does not enforce access control.

Set these repository Actions **variables**, not secrets:

| Variable | Value |
|---|---|
| `DAPLAB_PROJECT` | The exact project tag registered in DAPLab member information |
| `DAPLAB_OWNER` | The operator's IAM username and `billing-tag1` value |
| `DAPLAB_ACCOUNT_ID` | The 12-digit DAPLab AWS account ID |

Configure the DAPLab IAM user through the standard AWS CLI credential chain on the controller host before registering the runner. The workflow inherits that runner-local configuration. Do not put AWS keys in this repository, repository variables, workflow definitions, artifacts, or the EC2 worker.

The workflow preserves the exact account and IAM-user checks without using an assumed role. This follows the DAPLab AWS user guide's IAM-user requirement. The existing provisioner enforces mandatory billing tags, resource naming, `us-east-1`, encrypted storage, and private S3 access.

Publish the pinned engine revision before enabling the controller. A fresh `uv sync --frozen` and the EC2 bootstrap must download that revision from the engine repository.

Use **Actions > Alpha benchmark after maintainer merge > Run workflow** on `main` to rerun one named system after setup. Start a manual rerun only when no alpha run is active. This is alpha smoke automation, not calibrated production ranking or public website hosting.

### Production Target (`prod` Phase, One Fixed Worker per Database)

The provisional production profile uses one On-Demand **`m7a.2xlarge`** worker for each self-hosted database. Each worker has 8 physical CPU cores and 32 GiB of memory. It also has a 40 GiB `gp3` root volume and a dedicated 200 GiB `gp3` data volume. All workers in one ranked cohort use this fixed profile. When implemented, the launcher may start database workers concurrently. Each worker will run Microbench and Macrobench sequentially for one database.

The full suite configures at most 16 concurrent database clients, which is two clients per physical core on this profile. The 32 GiB memory allocation is twice MatrixOne's 16 GiB standalone test recommendation. The 200 GiB data volume is the initial allowance for the dataset, branch history, write-ahead logs, and temporary data. These inputs do not prove that the profile has sufficient capacity. Complete the [required full calibration](requirements/README.md#official-aws-compute) before the first ranked release, and change the fixed cohort profile if calibration finds memory exhaustion, disk exhaustion, or sustained EBS saturation.

The merge-trigger workflow runs the alpha profile only. No production fleet launcher exists yet. Maintainers must perform the production steps below.

The production launcher will own EC2 placement. A later version can select an instance type for each database without changing `aws_worker.sh`. Before that version mixes instance types, result provenance and ranking groups must separate runs by instance type.

1. Provision one clean **Ubuntu 24.04 LTS (`x86_64`)** On-Demand `m7a.2xlarge` for each selected self-hosted database. Use a 40 GiB `gp3` root volume. Attach a 200 GiB `gp3` data volume at the 3,000 IOPS and 125 MiB/s baseline. Format the data volume as `mkfs.xfs -m crc=1,reflink=1`. Mount it at `/mnt/branchbench` so PostgreSQL 18 `file_copy_method=clone` uses real copy-on-write reflinks.
2. Stop and disable conflicting OS and benchmark services (`postgresql`, `pg18-bench`, `mysql`, `mariadb`, `dolt`, `doltgres`, `matrixone`, `seekdb`, `unattended-upgrades`).
3. On each worker, run one database from the same clean commit using `leaderboard/aws_worker.sh`. The worker enforces `--batch-deadline-min`, verifies server stop and cleanup, and validates every artifact that it produces:

```bash
./leaderboard/aws_worker.sh --systems dolt --machine aws-m7a-2xlarge-gp3-200-dolt --preset full --data-mount /mnt/branchbench --batch-deadline-min 720
```

4. Upload the validated artifacts before stopping or terminating each worker. Then list the validated result and campaign paths in `leaderboard/publish.json`, build the static production bundle with `uv run --frozen python -m leaderboard.site --phase prod`, and sync `leaderboard/.site/prod/` to S3 and CloudFront or GitHub Pages.

Every published record names what produced it: the leaderboard commit and dirty state (and, for campaigns, a digest of the exact sources), the `uv.lock` digest, the engine distribution with its Git commit (`engine`), the workload digest (`suite_sha256` and `dataset_sha256` for the microbench, `base_config_sha256` and `config_sha256` for a scenario), and the machine. The validators reject a record whose engine is not one full Git revision.

---

## What is measured

The **Microbench (`Operations`)** lane times eight branch, read, and write primitives on a deterministic CH-benCHmark seed (`leaderboard/suite.json`, `seed: 20260929`, `tries: 3`):

1. **Time to first query** (`time_to_first_query`, batch of 1): Create a branch from the tip of the four-branch chain, open a connection to it, and read one row of `item`.
2. **Branch create** (`branch_create`, batch of 1): Create a child branch from the tip of the chain without connecting.
3. **Branch connect** (`branch_connect`, batch of 100): Switch the connection across the four chain branches 100 times; the chain itself is built untimed before the operations.
4. **Point read** (`read`, batch of 1,000): Single-row primary-key lookups on `item` inside a fresh branch.
5. **Range read** (`range_read`, batch of 200): 100-row range scans on `item` inside a fresh branch.
6. **Point insert** (`insert`, batch of 1,000): Single-row inserts into `item` on an isolated branch.
7. **Point update** (`update`, batch of 1,000): Single-row primary-key updates on `item` on an isolated branch.
8. **Range update** (`range_update`, batch of 200): 100-row range updates on `item` on an isolated branch.

Alongside the eight operations, each run records **`provision_time`** (the connector's `provision()`: creating the empty run database) and **`load_time`** (the connector's `load()`: loading the SQL seed into it).

**Scoring**: Each category (**First query**, **Reads & writes**, **Load**) is scored relative to the fastest comparable system in that workload (`×1.00` is fastest, lower is better) using a shifted geometric mean (`s = 0.01s` shift for operation categories, no shift for **Load**).

---

## Agent workflows

The **Macrobench (`Agent workflows`)** lane runs the engine's packaged presets (`macrobench/configs/<scenario>.textproto` for `--preset full`, `<scenario>_mini.textproto` for `--preset mini`): six end-to-end stateful AI agent scenarios in isolated child processes:

1. **Evaluate agent rollouts (`rl_env`)**: Parallel repair rollouts branch from a task checkpoint, execute multi-turn episodes, get scored, and are deleted without merging into `main`.
2. **Manage context history (`context_mgmt`)**: Candidate plans branch from `main`; the winning candidate fast-forwards `main`, bad commits are reverted, and later work is rebased.
3. **Coordinate multiple agents (`multi_agent`)**: Concurrent specialist branches modify shared tables and merge serially into `main` under a deterministic conflict policy.
4. **Develop against live data (`dev_agent`)**: A feature branch develops alongside background production writes, rebases onto the latest `production` head, and passes a quiet review window.
5. **Recover from a bad deployment (`ops_agent`)**: Investigation branches inspect a faulty rollout while `production` resets to the last known-good commit checkpoint.
6. **Ingest and merge data (`data_agent`)**: An ingestion batch branch rewinds and retries a failed validation step, rebases onto `warehouse`, and fast-forward merges.

**Outcomes & Ranking**: Every scenario attempt is classified from its execution evidence and teardown check into one of five outcomes:

- **`verified`**: Every expected work unit succeeded and every applicable correctness invariant passed. Only `verified` attempts have a **Completion time**. Cleanup is a separate verdict on the attempt: a campaign with an attempt whose cleanup is not `verified` fails validation and leaves the board as a whole.
- **`incomplete`**: Work units were skipped, an operation stalled and was cancelled, the adapter reported a branching verb as unsupported (`dblib.db_api.UnsupportedOperation`) and the scenario stopped there, a correctness check was disabled or not applicable, a history reference fell back to a branch head, or the campaign ran in native-only mode.
- **`failed`**: A work unit, setup step, worker, unexplained operation or correctness invariant failed, or more work units finished than the workload expected.
- **`timed_out`**: The runtime cap or the parent's deadline ended the scenario before it finished.
- **`unverified`**: The evidence cannot be classified: the child could not be started, the parent was interrupted, the child left no readable result, or the result is malformed.

Systems are ranked by one selected workflow's completion time at a time (`verified` attempts first, fastest first). There is no composite score across workflows.
