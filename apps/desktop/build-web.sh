#!/usr/bin/env bash
# Builds the viewer page that both apps carry inside the program file.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

pnpm -w sync:rhwp
pnpm --filter "@vellum-sdk/desktop..." build
# Without its engine a format opens to an empty page, so do not ship such a build.
for engine in pdfium.mjs pdfium.wasm vellum_core.mjs vellum_core.wasm rhwp.js rhwp_bg.wasm; do
  if [ ! -s "dist/vellum-assets/wasm/$engine" ]; then
    echo "Missing engine file: $engine. Run 'pnpm build:wasm' first." >&2
    exit 1
  fi
done
