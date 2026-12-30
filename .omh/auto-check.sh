#!/bin/bash
# Fast check of changed files only: auto-fix, lint, boundaries, related unit tests.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v cargo >/dev/null || PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
paths_file=$(mktemp)
trap 'rm -f "$paths_file"' EXIT
node scripts/git-paths.mjs > "$paths_file"
files=()
web=()
tests=()
has_rust=no
while IFS= read -r -d '' f; do
  files+=("$f")
  case "$f" in
    *.ts|*.tsx|*.js|*.mjs|*.json|*.css|*.html|*.svelte) web+=("$f") ;;
  esac
  case "$f" in
    packages/*/src/*.ts|packages/*/tests/*.ts) tests+=("$f") ;;
  esac
  case "$f" in
    *.rs|*Cargo.toml|*Cargo.lock) has_rust=yes ;;
  esac
done < "$paths_file"
[ ${#files[@]} -gt 0 ] || { echo "auto-check: no changed files"; exit 0; }

if [ ${#web[@]} -gt 0 ]; then
  pnpm exec biome check --write --reporter=concise --diagnostic-level=error --no-errors-on-unmatched -- "${web[@]}"
fi
node scripts/custom-lint.mjs "${files[@]}"
[ -s .cache/others-editing ] || node scripts/check-boundaries.mjs | tail -20
if [ "$has_rust" = yes ]; then
  cargo fmt --all
  cargo clippy --workspace --all-targets --message-format=short -- -D warnings
fi
if [ ${#tests[@]} -gt 0 ]; then
  if [ -f packages/core/dist/index.js ]; then
    pnpm exec vitest related --run --reporter=dot "${tests[@]}"
  else
    echo "auto-check: unit tests NOT run, packages are not built (pnpm build)"
  fi
fi
