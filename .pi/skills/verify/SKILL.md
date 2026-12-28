---
name: verify
description: Start Vellum, drive the viewer in a browser and confirm that a change works. Use after changing packages/core, packages/ui, a wrapper or a Rust crate, before reporting it done.
---

# Verify a Vellum change

## Prepare
1. `pnpm install --frozen-lockfile`
2. `packages/core/assets/wasm/` must hold `pdfium.wasm`, `vellum_core.wasm` and `rhwp_bg.wasm`; Git ignores them. Get them from the newest green main run (kept one day):
   `gh run download <run id> -n wasm-assets-<full commit sha> -D packages/core/assets/wasm`
   Otherwise run `pnpm build:wasm:docker` and `pnpm sync:rhwp`. After a change in `crates/` the assets must be rebuilt.
3. `pnpm build`. The hosts load `packages/*/dist`, so build again after every source change.

## Drive the app
- `node tests/hosts/serve.mjs wc dev` serves the Web Component at http://localhost:5283. Other hosts and ports are in `tests/hosts/targets.mjs`; `/workspace.html` is the workspace.
- Open a file with the `#file-picker` input inside `vellum-viewer` (shadow DOM). Samples are in `tests/fixtures/`. Build small synthetic Office files with the helpers `docx-table-fixture.ts`, `pptx-table-fixture.ts` and `xlsx-style-fixture.ts` in `tests/hosts/`.
- Look at what a user sees: the drawn page, search highlights, links, warnings and the console.

## Confirm
1. Write a test that fails without the change: Vitest in `packages/*/tests/`, and a spec in `tests/hosts/` when the result is visible.
2. One spec on one host: `pnpm exec playwright test -c tests/hosts/playwright.config.ts --project=wc tests/hosts/<file>`. Leave out `--project` for all eight hosts. `VELLUM_MATRIX=full` adds Firefox and WebKit; projects are then named like `wc-webkit`.
3. Main journeys on every host, as CI runs them: `pnpm test:matrix`.
4. Everything else: `bash .omh/check.sh` (about 2 minutes). It also formats files.

The playwright config starts all eight servers on ports 5280-5287 and fails if one is taken. Set `VELLUM_HOST_<NAME>_PORT` to move one. A 5-second timeout or a "scales linearly" failure under heavy load is often noise: run that file alone before judging it.
