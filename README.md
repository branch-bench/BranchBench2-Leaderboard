# BranchBench2 Leaderboard

`BranchBench2-Leaderboard` runs, validates, and publishes database branching benchmarks built on the [BranchBench2](https://github.com/branch-bench/BranchBench2) engine. Every published entry links to its raw JSON measurement record.

## Setup

Install `uv`, Node.js 24+, and the database tools required for the systems you want to run. Sync the Python environment and install frontend dependencies from the repository root:

```bash
uv sync --frozen
npm ci
```

## Running Locally

Start the local leaderboard preview and benchmark launcher on loopback:

```bash
uv run --frozen python -m leaderboard.serve --phase local
```

Run individual benchmark suites directly from the command line against a configured system:

```bash
# 8-operation branch scaling microbenchmark
uv run --frozen python -m leaderboard.verbs dolt_mysql --scale 1 --machine local-dev

# 6-scenario agent workflow macrobenchmark (mini smoke workload or full workload)
uv run --frozen python -m leaderboard.run_macro dolt_mysql --preset mini --machine local-dev

# Point and range data-operation extension lane
uv run --frozen python -m leaderboard.dataops dolt_mysql --machine local-dev
```

Assemble the static local site without starting the HTTP server:

```bash
uv run --frozen python -m leaderboard.site --phase local
```

## Checks and Tests

Run the Python test suite and the frontend type, lint, format, unit, and bundle checks:

```bash
uv run --frozen python -m pytest -q leaderboard
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
```
