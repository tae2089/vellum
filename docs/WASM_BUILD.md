# Dual-WASM Build, ABI Verification & Docker Isolation

This document defines the reproducible toolchain contract, MSRV compatibility check, Worker ABI verification, and run-isolated local Docker build workflow introduced in Phase 109-3 (`#1273`, `#1293`, `#1376`, `#1380`).

## 1. Single Source of Truth (`native/wasm-toolchain.json`)

All WASM builds read pinned versions from [native/wasm-toolchain.json](../native/wasm-toolchain.json):

- `rustVersion`: Exact `rustc` version installed in the Docker builder and checked by `native/build-wasm.sh`.
- `rustTarget`: Target triple (`wasm32-unknown-emscripten`).
- `emscriptenVersion`: Exact Emscripten version (`emcc`).
- `emsdkBaseImage`: Multi-arch base image pinned by immutable `@sha256:...` digest.
- `pdfium`: Pinned PDFium release tag, version, and SHA-256 archive hash.

`native/build-wasm.sh` always builds Rust with `cargo build --release --locked` so `Cargo.lock` is never drifted during builds. `.github/dependabot.yml` monitors `/docker` weekly so base-image digest updates arrive via reviewed PRs.

### Verification Command

```bash
node scripts/check-wasm-toolchain.mjs
# Strict CI mode (fails if a workflow runs native/build-wasm.sh without pinning):
node scripts/check-wasm-toolchain.mjs --require-ci-pin
```

## 2. MSRV Compatibility Check (`scripts/check-msrv-compat.mjs`)

Matching Rust and Emscripten versions across CI and Docker is not sufficient if a locked crate requires a newer Rust compiler than the pinned image (for example, `Cargo.lock` containing `uuid@1.30.0`, which requires Rust `>= 1.89.0`, previously broke `RUST_VERSION=1.86.0`).

```bash
pnpm install --frozen-lockfile
node scripts/check-msrv-compat.mjs
# Check offline or against an alternate Rust version:
node scripts/check-msrv-compat.mjs --rust-version 1.89.0
node scripts/check-msrv-compat.mjs --offline --json
```

Failure categories reported by `check-msrv-compat.mjs`:

| Code                          | Meaning                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------ |
| `EDITION_INCOMPATIBLE`        | Workspace `edition` (e.g., `2024` -> Rust `1.85.0`) exceeds pinned `rustVersion`.          |
| `WORKSPACE_MSRV_INCOMPATIBLE` | Workspace `rust-version` exceeds pinned `rustVersion`.                                     |
| `WORKSPACE_MSRV_INVALID`      | The specified `rust-version` is not a bare Rust version string.                            |
| `CARGO_TOML_INVALID`          | The manifest could not be parsed as TOML.                                                  |
| `DEP_MSRV_INCOMPATIBLE`       | One or more locked crates require a newer Rust version (prints crate name, version, MSRV). |
| `METADATA_UNAVAILABLE`        | `cargo metadata --format-version=1 --locked` could not run.                                |

## 3. Worker Dual-WASM ABI Check (`scripts/check-worker-wasm-abi.mjs`)

Checks required vs optional exports for both `pdfium.wasm` and `vellum_core.wasm` inside a dedicated Node `worker_threads` Worker context and runs synthetic smoke calls (`_FPDF_InitLibrary`, `_FPDF_GetLastError`, `_malloc`/`_free`, `_vellum_rs_version`, store/index lifecycle).

- **Required symbols**: Missing or non-callable symbols fail the check (`status: "fail"`).
- **Optional symbols**: Missing optional symbols report `status: "degraded"` with explicit fallback behavior (never crashes the Worker). See `WASM_ABI_SPEC` in `scripts/check-worker-wasm-abi.mjs` for the complete list and fallback table.
- **Privacy (`#819`)**: Output includes ONLY module names, statuses, missing counts, and `smokeOk` booleans. Never commit `.wasm` artifacts.

```bash
# Local (exits 0 with SKIPPED if WASM artifacts are not built yet):
node scripts/check-worker-wasm-abi.mjs

# CI (fails if WASM artifacts are missing):
node scripts/check-worker-wasm-abi.mjs --require-artifacts
```

## 4. Isolated Local Docker Builds (`docker/build-wasm-docker.sh`)

Each run of `docker/build-wasm-docker.sh` isolates itself so concurrent branch builds never overwrite shared tags or mix outputs:

1. Reads `emscriptenVersion`, `rustVersion`, and `rustTarget` from `native/wasm-toolchain.json`.
2. Generates a unique run ID (`VELLUM_DOCKER_RUN_ID` or timestamp + PID + random).
3. Builds into a run-scoped image tag (`vellum-wasm-builder:run-<RUN_ID>`) and captures the immutable image ID via `--iidfile`. Never tags `vellum-wasm-builder:latest`.
4. Creates container `vellum-wasm-build-<RUN_ID>` from the immutable image ID with run-scoped output directory `VELLUM_WASM_OUT_DIR=/workspace/.run-out/<RUN_ID>`.
5. Stages artifacts into a temporary host directory and promotes them into `--out-dir` only after the build succeeds.
6. Cleans up **only** this run's container, run-scoped image tag (unless `VELLUM_KEEP_DOCKER_IMAGE=1`), and temp staging directory on `EXIT`, `INT`, and `TERM`.

```bash
bash docker/build-wasm-docker.sh
bash docker/build-wasm-docker.sh --out-dir ./tmp/wasm-out --cache-volume vellum-wasm-cache
```

## 5. CI Workflow Integration Snippets

When wiring these checks into `.github/workflows/ci.yml` or `.github/workflows/security-audit.yml`:

```yaml
- name: Verify WASM toolchain parity and MSRV compatibility
  run: |
    node scripts/check-wasm-toolchain.mjs --require-ci-pin
    node scripts/check-msrv-compat.mjs

- name: Read pinned WASM toolchain versions
  id: wasm_toolchain
  run: |
    node -e '
      const fs = require("node:fs");
      const cfg = JSON.parse(fs.readFileSync("native/wasm-toolchain.json", "utf8"));
      fs.appendFileSync(process.env.GITHUB_OUTPUT,
        `rust=${cfg.rustVersion}\ntarget=${cfg.rustTarget}\nemsdk=${cfg.emscriptenVersion}\n`);
    '

- name: Setup Rust toolchain (pinned)
  uses: dtolnay/rust-toolchain@e3de266d830a87de7ef0d2a8fd0427848d6e58f1
  with:
    toolchain: ${{ steps.wasm_toolchain.outputs.rust }}
    targets: ${{ steps.wasm_toolchain.outputs.target }}

- name: Setup Emscripten (pinned)
  uses: emscripten-core/setup-emsdk@4528d102f7230f0e7b276855c01ea1159be0e984
  with:
    version: ${{ steps.wasm_toolchain.outputs.emsdk }}

- name: Verify built Dual-WASM Worker ABI
  run: node scripts/check-worker-wasm-abi.mjs --require-artifacts
```
