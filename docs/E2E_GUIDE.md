# E2E Testing Guide (Preflight, Server Isolation & Browser Matrix)

This guide documents the clean-checkout E2E workflow, Playwright server isolation, configurable parallelism, and the 3-browser dev vs production preview reopen regression suite.

## 1. Clean-Checkout Sequence (`#1381`)

From a fresh checkout, follow this exact sequence so missing prerequisites are reported before Playwright attempts test collection:

```bash
# 1. Install dependencies
pnpm install

# 2. Prepare Dual-WASM assets (and optional HWP assets)
pnpm build:wasm:docker   # or: pnpm build:wasm
pnpm sync:rhwp           # optional HWP assets

# 3. Build all packages and demos
pnpm build:all

# 4. Run E2E preflight check (exits non-zero if any required item is missing)
node scripts/e2e-preflight.mjs --browsers=chromium,webkit,firefox

# 5. Run Playwright E2E tests
pnpm exec playwright test
```

### Preflight Behavior

`scripts/e2e-preflight.mjs` checks:

- Workspace Playwright package (`node_modules/@playwright/test/package.json`)
- Built SDK & demo outputs (`packages/{core,ui,react,vue}/dist/index.js`, `apps/demo-{react,vue}/dist/index.html`)
- Required Dual-WASM assets (`pdfium.js`, `pdfium.mjs`, `pdfium.wasm`, `vellum_core.mjs`, `vellum_core.wasm`)
- Optional HWP assets (`rhwp.js`, `rhwp_bg.wasm`) — reported as optional by default, blocking with `--require-hwp`
- Selected Playwright browser executables (`chromium`, `webkit`, `firefox`)

Preflight **never** auto-installs packages/browsers or publishes artifacts. When required items are missing, it prints each item and exact recovery commands and exits with code `1` so a readiness failure is never counted as a test pass.

Useful flags:

```bash
node scripts/e2e-preflight.mjs --browser=webkit
node scripts/e2e-preflight.mjs --browsers=chromium,firefox --require-hwp
node scripts/e2e-preflight.mjs --json
```

## 2. Playwright Server Isolation & Parallelism (`#1402`)

### No Personal Server Reuse

All Playwright configs (`playwright.config.ts`, `playwright-demo-logs.config.ts`, `playwright-csp.config.ts`) enforce `reuseExistingServer: false` so an already-running personal dev server is never mixed into automated test results.

### Isolated Ephemeral Servers

For tests that need guaranteed fault containment across parallel workers, use `startIsolatedDemoServer()` from `tests/e2e/isolated-server.ts`:

- Starts a dedicated Vite `dev` or `preview` server bound to `127.0.0.1:0` (OS-assigned ephemeral port).
- Faults on one isolated server (verified in `tests/e2e/server-isolation.spec.ts`) do not propagate to sibling servers.
- Always closes cleanly on pass, fail, `SIGINT`, `SIGTERM`, or `beforeExit`.

### Configurable Parallelism (Local & CI)

Control worker counts and server ports via environment variables:

| Variable            | Default (Local)    | Default (CI) | Purpose                                       |
| ------------------- | ------------------ | ------------ | --------------------------------------------- |
| `VELLUM_PW_WORKERS` | Playwright default | `2`          | Worker concurrency in `playwright*.config.ts` |
| `VELLUM_REACT_PORT` | `5173`             | `5173`       | React demo server port                        |
| `VELLUM_VUE_PORT`   | `5174`             | `5174`       | Vue demo server port                          |
| `VELLUM_CSP_PORT`   | `4175`             | `4175`       | CSP preview server port                       |

Examples:

```bash
# Single-worker debug run
VELLUM_PW_WORKERS=1 pnpm exec playwright test tests/e2e/demo-reopen-matrix.spec.ts

# Parallel isolated server containment check
VELLUM_PW_WORKERS=3 pnpm exec playwright test tests/e2e/server-isolation.spec.ts
```

## 3. React & Vue PDF Reopen Matrix (`#1378`)

`tests/e2e/demo-reopen-matrix.spec.ts` validates **both** `dev` and `preview` (production build) servers separately for React and Vue across `chromium`, `webkit`, and `firefox`:

1. Confirms `self.crossOriginIsolated === true` on initial load.
2. Opens `tests/fixtures/korean-sample.pdf`, checks page 1 text and `SAB: ON` Worker readiness.
3. Searches for `"Vellum"` and verifies match count `1 / 1`.
4. Closes the document (`clearDocument()`) and verifies `.empty-state`.
5. Reopens the same PDF, re-verifies `self.crossOriginIsolated === true` and `SAB: ON`.
6. Advances to page 2 (`2페이지`, input value `"2"`) and searches `"2페이지"` (`1 / 1`).
7. Asserts zero missing `COOP`/`COEP` headers across all document, Worker, and WASM responses (including `304 Not Modified`).

Each passing run prints a minimal JSON summary containing only `browser`, `mode`, `framework`, and `passedSteps`.

```bash
node scripts/e2e-preflight.mjs --browsers=chromium,webkit,firefox
pnpm exec playwright test tests/e2e/demo-reopen-matrix.spec.ts --workers=3
```

For self-hosted static deployment and subpath (`/vellum/`) verification, see [SELF_HOSTING.md](./SELF_HOSTING.md).
