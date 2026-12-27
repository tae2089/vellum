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
