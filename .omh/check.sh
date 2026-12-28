#!/bin/bash
# Full check: auto-fix, then everything CI's verify job runs. About 2 minutes.
set -euo pipefail
cd "$(dirname "$0")/.."
# Homebrew's rustup keeps cargo outside PATH.
command -v cargo >/dev/null || PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
if [ -s .cache/others-editing ]; then
  echo "check: other agents are editing this folder (.cache/others-editing); run it in a clean worktree" >&2
  exit 1
fi
pnpm exec biome check --write --reporter=concise --diagnostic-level=error .
cargo fmt --all
pnpm verify
