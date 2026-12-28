#!/bin/bash
# Fast check of changed files only: auto-fix, lint, boundaries, related unit tests.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v cargo >/dev/null || PATH="/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH"
changed=$({ git diff --name-only --diff-filter=d HEAD; git ls-files --others --exclude-standard; } | sort -u)
# Path prefixes that other agents are editing right now, one per line: leave those files alone.
if [ -s .cache/others-editing ]; then
  all=$(grep -c . <<<"$changed" || true)
  changed=$(awk 'NR==FNR { if ($0 != "") skip[$0]; next } { for (p in skip) if (index($0, p) == 1) next; print }' \
    .cache/others-editing - <<<"$changed")
  echo "auto-check: skipped $((all - $(grep -c . <<<"$changed" || true))) files other agents are editing"
fi
files=()
while IFS= read -r f; do [ -n "$f" ] && files+=("$f"); done <<<"$changed"
[ ${#files[@]} -gt 0 ] || { echo "auto-check: no changed files"; exit 0; }

pick() { printf '%s\n' "${files[@]}" | grep -E "$1" || true; }
web=(); while IFS= read -r f; do [ -n "$f" ] && web+=("$f"); done < <(pick '\.(ts|tsx|js|mjs|json|css|html|svelte)$')
if [ ${#web[@]} -gt 0 ]; then
  pnpm exec biome check --write --reporter=concise --diagnostic-level=error --no-errors-on-unmatched "${web[@]}"
fi
node scripts/custom-lint.mjs "${files[@]}"
[ -s .cache/others-editing ] || node scripts/check-boundaries.mjs | tail -20
if [ -n "$(pick '\.rs$|Cargo\.(toml|lock)$')" ]; then
  cargo fmt --all
  cargo clippy --workspace --all-targets --message-format=short -- -D warnings
fi
tests=(); while IFS= read -r f; do [ -n "$f" ] && tests+=("$f"); done < <(pick '^packages/.*/(src|tests)/.*\.ts$')
if [ ${#tests[@]} -gt 0 ]; then
  if [ -f packages/core/dist/index.js ]; then
    pnpm exec vitest related --run --reporter=dot "${tests[@]}"
  else
    echo "auto-check: unit tests NOT run, packages are not built (pnpm build)"
  fi
fi
