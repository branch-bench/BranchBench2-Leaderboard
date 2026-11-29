#!/usr/bin/env bash
# Manage DAPLab AWS worker stacks (alpha and prod) for the BranchBench leaderboard.
#
# Usage:
#   ./leaderboard/aws_runner.sh run --daplab-project <project> --owner <uni> --daplab-account-id <account>
#   ./leaderboard/aws_runner.sh status --daplab-project <project> --owner <uni> --daplab-account-id <account>
#   ./leaderboard/aws_runner.sh collapse --daplab-project <project> --owner <uni> --daplab-account-id <account>

set -euo pipefail

BOARD_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$BOARD_DIR/.." && pwd)"
cd "$ROOT_DIR"

if [ -x "$ROOT_DIR/.venv/bin/python" ]; then
  PYTHON="$ROOT_DIR/.venv/bin/python"
elif command -v uv >/dev/null 2>&1; then
  exec uv run --frozen python -m leaderboard.aws_runner "$@"
else
  PYTHON="${PYTHON:-python3}"
fi

exec "$PYTHON" -m leaderboard.aws_runner "$@"
