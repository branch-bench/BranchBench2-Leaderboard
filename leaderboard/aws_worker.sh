#!/bin/bash
# Run the BranchBench leaderboard sequentially on a single AWS worker VM (economic 1-VM model).
#
# Usage from repository root:
#   ./leaderboard/aws_worker.sh --machine aws-i4i-2xlarge [options]
#
# Options:
#   --machine <label>            Machine label recorded in result files (default: $machine)
#   --preset <mini|full>         Macrobench preset: mini or full (default: full)
#   --lane <all|micro|macro>     Which benchmark lanes to execute (default: all)
#   --systems "<sys1 sys2>"      Space- or comma-separated systems (default: all local systems,
#                                plus hosted systems when --client-location is given)
#   --scales "<1 2 4 8>"         Warehouse scales of the micro lane (default: all four)
#   --verbs <v1,v2>              Branch operations of the micro lane (default: all eight)
#   --axes <a1,a2>               Condition axes of the micro lane (default: all)
#   --macro-mode <mode>          simulation (default), native-only, or both
#   --micro-deadline-min <min>   Deadline of one micro run (default: 180)
#   --macro-deadline-min <min>   Deadline of one macro workflow (default: the preset's)
#   --resume                     Skip a step whose valid record from the same sources is on the board
#   --client-location <value>    Non-empty hosted-system opt-in; not stored in benchmark records
#   --data-mount <path>          Base directory on an XFS (reflink=1) volume for database storage
#   --batch-deadline-min <min>   Wall-clock timeout in minutes for the entire batch (default: 720)
#   --poweroff                   Power off the VM (sudo -n shutdown -h now) when the batch completes
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if command -v uv >/dev/null 2>&1; then
    exec uv run --frozen python -m leaderboard.aws_worker "$@"
else
    exec "${PYTHON:-python3}" -m leaderboard.aws_worker "$@"
fi
