# BranchBench2-Leaderboard

The BranchBench leaderboard application: the database system integrations under `leaderboard/systems/<system>/`, the benchmark runners, the validators, the publication manifest and the static site. The benchmark engine (the `db-fork` distribution, built from the BranchBench2 repository) is pinned to one Git revision in `pyproject.toml` and `uv.lock`.

- [Database developer guide](leaderboard/README.md): how to add a system and verify it locally.
- [Technical architecture](leaderboard/architecture.html): the pipeline, the run lifecycle and the engine seam.
- [Hardware requirements](leaderboard/requirements/README.md): the official compute profile.
- [Maintainer-merge setup](leaderboard/README.md#maintainer-merge-trigger): trusted controller, DAPLab billing variables, and fresh alpha workers.

```bash
uv sync --frozen                                           # installs the pinned engine
uv run python -m leaderboard.run dolt --machine dev-box    # one microbenchmark run
uv run python -m pytest && node leaderboard/test_page.cjs  # the verification suite
```
