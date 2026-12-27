# CI Security & Artifact Verification

This guide documents local run commands and CI gates for workflow pinning (`#1208`),
package/asset/fixture checks (`#1272`), and npm dependency audit enforcement (`#1407`).

## 1. Workflow Action Pinning & Checkout Checks (`#1208`)

Run locally before pushing changes under `.github/workflows/`:

```sh
node scripts/check-workflows.mjs
```

Rules checked on every `.yml` / `.yaml` file in `.github/workflows/` (and wired into `.github/workflows/ci.yml`):

- **External action SHA pin (`external-action-sha-pin`)**: Every external `uses:` target (`owner/repo@ref`, including job-level reusable workflows) must be pinned to a full 40-character lowercase commit SHA.
- **Local actions**: Targets starting with `./` are recognized as local actions and are exempt from SHA pinning.
- **Checkout credentials (`checkout-persist-credentials`)**: Every `actions/checkout` step must explicitly set `with.persist-credentials: false`.
- **Unparseable / unsupported constructs (`unavailable`)**: Missing/empty workflow directories, tab indentation, unbalanced quotes, YAML merge/alias syntax, flow mappings on `with:`/`steps:`, expressions (`${{ ... }}`) in `uses:` or `persist-credentials`, and `docker://`/`http(s)://` targets are reported explicitly as `unavailable` and fail the check rather than passing silently.
- **Privacy-safe output (`#819`, `#1208`)**: Findings print strictly `[<status>] <relative-path> (<rule>)` with no raw YAML snippets, comments, secrets, or absolute paths.

To check an alternate directory:

```sh
node scripts/check-workflows.mjs --dir path/to/workflows
```

## 2. Package Files, WASM Asset Manifest & Fixtures Manifest (`#1272`)

`.github/workflows/ci.yml` executes these checks after `pnpm verify` (`build:all`),
`bash native/build-wasm.sh`, and `pnpm sync:rhwp`:

```sh
# 1. Verify packed SDK files and required runtime WASM assets
node scripts/verify-package-files.mjs

# 2. Generate and verify deterministic WASM asset manifest (fails if assets missing/empty)
node scripts/generate-asset-manifest.mjs --out /tmp/asset-manifest.json

# 3. Verify E2E fixture registration, required metadata fields, and missing/extra files
node scripts/verify-fixtures-manifest.mjs
```

Key failure guarantees:

- `verify-package-files.mjs` fails if any expected package `package.json` is missing, `npm pack --dry-run` fails or returns an empty list, any required `dist/` file or runtime WASM asset (`pdfium.mjs`, `pdfium.wasm`, `vellum_core.mjs`, `vellum_core.wasm`, `rhwp.js`, `rhwp_bg.wasm`) is missing, or forbidden/unexpected files (`src/`, `tests/`, `.cache/`, `node_modules/`, `_workspace/`, `.git/`, `.env*`, `.pem`, `.key`, `.log`, `.tgz`) are packed.
- `generate-asset-manifest.mjs` fails if `packages/core/assets/wasm` does not exist, produces zero assets, contains invalid/zero-byte digests, or misses any required runtime WASM asset.
- `verify-fixtures-manifest.mjs` fails if `tests/fixtures/` or `MANIFEST.json` is missing, empty, has missing metadata fields, duplicate entries, unregistered extra files, or registered files missing on disk.

## 3. npm Dependency Audit Failure Enforcement (`#1407`)

`.github/workflows/security-audit.yml` runs `pnpm audit --audit-level=high --json`,
`node scripts/check-audit-exceptions.mjs`, `cargo audit --json`, and
`node scripts/security-audit-summary.mjs --min-severity high --registry scripts/audit-exceptions.json`.

Status semantics:

- `passed`: No unexcepted vulnerabilities at or above `--min-severity` (or all matching advisories are covered by valid, unexpired `npm` entries in `scripts/audit-exceptions.json`).
- `policy_failed`: Vulnerabilities at or above `--min-severity` exist without a valid, unexpired `npm` exception in `scripts/audit-exceptions.json`.
- `error`: Network/registry failure, invalid JSON output, or tool error (distinct from `policy_failed`).
- `not_run`: Required check did not execute.

Any status other than `passed` exits with status code `1` and marks the CI job failed.
Exceptions are only accepted from `scripts/audit-exceptions.json` with complete
`ownerRole`, `approvalRef`, and unexpired `reviewExpiresAt` (`YYYY-MM-DD` strictly after the check date).
Public summaries print strictly check name, status, and next action (`#819`, `#1106`).

## 4. Scheduled 3-Browser Security Regression Matrix (`#1209`)

`.github/workflows/security-audit.yml` preserves the fast PR Chromium regression gate (`#816`)
in `security-e2e` and adds `security-e2e-scheduled` for `schedule` and `workflow_dispatch` runs.

- Each Playwright project (`chromium`, `webkit`, `firefox`) runs independently with `--trace=off --reporter=json` so a failure in one browser does not stop the remaining browsers.
- `node scripts/security-browser-summary.mjs` writes a privacy-safe Markdown summary containing strictly browser name, status (`passed`, `failed`, `zero_tests`, `missing`, `error`), and numeric `passed` / `failed` / `skipped` counts.
- Overall status fails (`exit 1`) if any required browser result is missing, runs zero tests (including skipped-only suites), has test failures, has top-level Playwright errors, or returns a non-zero exit code.
- **No public raw artifacts (`#819`, `#1209`)**: Raw Playwright JSON reports are written to `$RUNNER_TEMP` and deleted on job exit (`trap ... EXIT`). No traces, screenshots, or report artifacts are uploaded publicly.

### Local Per-Browser Rerun Commands

After `pnpm build:wasm && pnpm build:all`, run each browser independently:

```sh
pnpm exec playwright test tests/e2e/security-regressions.spec.ts --project=chromium --trace=off
pnpm exec playwright test tests/e2e/security-regressions.spec.ts --project=webkit --trace=off
pnpm exec playwright test tests/e2e/security-regressions.spec.ts --project=firefox --trace=off
```

To verify the summary helper against local JSON outputs:

```sh
node scripts/security-browser-summary.mjs \
  --required chromium,webkit,firefox \
  --result chromium=/tmp/pw-chromium.json \
  --result webkit=/tmp/pw-webkit.json \
  --result firefox=/tmp/pw-firefox.json
```

## 5. Source PR Triggers & Drift Check (`#1270`)

`.github/workflows/security-audit.yml` triggers `security-e2e` on PRs touching:

- `packages/**` and `crates/**` (all SDK and Rust source folders)
- Dependency manifests and lockfiles (`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `Cargo.toml`, `Cargo.lock`)
- Audit configuration, security scripts, and `tests/e2e/security-regressions.spec.ts`

Docs-only PRs (for example `docs/**`, `README.md`, `CHANGELOG.md`) do not match these filters,
so browser regressions are skipped by design. `.github/workflows/ci.yml` runs on every PR and
executes `node scripts/check-pr-path-coverage.mjs --step-summary` to:

- Verify every direct folder under `packages/` and `crates/` is covered by `pull_request.paths`.
- Flag stale source path entries whose folders no longer exist on disk.
- Confirm docs-only sample paths do not trigger the security browser job and print the skip reason.

Any security regression failure fails the PR check cleanly via `security-browser-summary.mjs`.

## 6. Scheduled Rust Release Workspace Tests (`#1297`)

`security-audit.yml` includes the `rust-release-tests` job for `schedule` and `workflow_dispatch`
runs. It preserves the `#952` release profile settings in `Cargo.toml`
(`overflow-checks = true`, `panic = "abort"`) and runs:

```sh
cargo test --workspace --release --locked --no-fail-fast
```

Separated `stdout` and `stderr` streams plus `cargo test --workspace --release --locked --no-run --message-format=json`
executable metadata are passed to `node scripts/rust-release-summary.mjs`:

- Explicitly labels the run profile (`dev` vs `release`) so development and release summaries are never conflated.
- Aggregates `unit`, `integration`, and `doc` test counts for both required crates (`vellum-core`, `vellum-wasm`).
- Fails (`exit 1`) on non-zero exit code, any test failure, aborted/missing `test result:` lines, unattributed test targets, missing required crate, or zero executed/passed unit or integration tests in either crate.
- Prints strictly profile, crate name, test counts, status, and reason codes (`#819`); raw logs live only in `$RUNNER_TEMP` and are deleted on exit.

### Native Rust Tests vs Browser WASM Tests

- **Native Rust release tests (`cargo test --workspace --release --locked`)** verify pure domain logic, XFDF/XML/Office/PDF parsing, cryptographic/signature verification, annotation/history limits, and `vellum-wasm` Rust FFI entry points under compiler optimizations with `#952` overflow checks and abort-on-panic semantics.
- **Browser WASM E2E tests (Playwright `chromium`, `webkit`, `firefox`)** separately verify compiled `wasm32-unknown-emscripten` modules, PDFium + `vellum_core` dual-WASM worker isolation, browser CSP/network blocking (for example external/same-origin XFDF image URLs), cyclic outline termination, `SharedArrayBuffer`/COOP/COEP behavior, and Shadow DOM rendering across real browser engines.
