# Self-Hosting Guide (Dual-WASM & Subpath Deployment)

This guide explains how to self-host Vellum's static runtime assets in an independent host application at either the root path (`/`) or a subpath (`/vellum/`), without relying on demo symlinks or publishing binaries to Git.

## 1. Asset Directory Layout

Vellum uses a **Dual-WASM** architecture running inside a Dedicated Web Worker, plus optional HWP and font resources:

```text
<public-root>/
└── vellum-assets/
    ├── wasm/
    │   ├── pdfium.js          # Required: PDFium classic loader (chromium/8230)
    │   ├── pdfium.mjs         # Required: Strict-CSP ES module wrapper
    │   ├── pdfium.wasm        # Required: PDFium WASM binary
    │   ├── vellum_core.mjs    # Required: Rust core ES module wrapper
    │   ├── vellum_core.wasm   # Required: Rust core WASM binary
    │   ├── rhwp.js            # Optional: HWP loader (@rhwp/core)
    │   └── rhwp_bg.wasm       # Optional: HWP WASM binary (@rhwp/core)
    ├── fonts/                 # Optional: CJK/Korean fallback fonts
    └── cmaps/                 # Optional: PDF CMap tables
```

> Do **not** commit `.wasm`, `.js`, or `.mjs` artifacts under `packages/core/assets/wasm/` or `apps/demo-*/public/vellum-assets/wasm/` (they are gitignored).

## 2. Prepare Assets & Build

Run these steps in order from a clean checkout:

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Build pinned Dual-WASM modules (PDFium chromium/8230 + Rust vellum-wasm)
pnpm build:wasm:docker   # recommended isolated build
# or, if Emscripten (emcc) is installed locally:
# pnpm build:wasm

# 3. (Optional) Copy HWP assets from @rhwp/core
pnpm sync:rhwp

# 4. Build all SDK packages and demo apps
pnpm build:all
```

To generate a SHA-256 asset manifest for integrity pinning (`assetIntegrity` / strict CSP):

```bash
node scripts/generate-asset-manifest.mjs --out vellum-asset-manifest.json
```

## 3. Configure `assetsPath` for Root and Subpath Deployments

Derive `assetsPath` from your bundler's base path so every Worker and WASM request stays strictly under your deployed prefix:

```ts
const baseUrl = import.meta.env.BASE_URL ?? "/";
const assetsPath = `${baseUrl.replace(/\/$/, "")}/vellum-assets`;
```

- **Root deployment (`/`)**: build with `base: "/"` and serve files at `/vellum-assets/wasm/*` (`assetsPath="/vellum-assets"`).
- **Subpath deployment (`/vellum/`)**: build with `base: "/vellum/"` and serve files at `/vellum/vellum-assets/wasm/*` (`assetsPath="/vellum/vellum-assets"`).
- **XLSX requires `vellum_core.wasm` + `vellum_core.mjs` (`#3875`)**: XLSX workbooks are parsed exclusively via Rust WASM (`VXW1`) inside the Office Worker using `assetsPath` (default: `/vellum-assets`). If those files are missing or unreachable, XLSX opens fail with `VellumError("WASM_LOAD_FAILED")` rather than falling back to a TypeScript parser.

## 4. Required Cross-Origin Isolation Headers

Dedicated Web Worker + `SharedArrayBuffer` requires these headers on **every** HTML, JS/MJS, Worker, and WASM response — including `304 Not Modified` conditional responses (WebKit drops isolation if `304` responses omit them during Worker reuse):

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

### Example: Nginx

```nginx
location /vellum/ {
  alias /var/www/vellum/;
  add_header Cross-Origin-Opener-Policy "same-origin" always;
  add_header Cross-Origin-Embedder-Policy "require-corp" always;
  add_header Cross-Origin-Resource-Policy "same-origin" always;
  types {
    application/wasm wasm;
    application/javascript js mjs;
  }
}
```

### Example: Node HTTP / Reverse Proxy

Set the headers before checking `If-None-Match` and sending `304`, so conditional responses always carry `COOP`, `COEP`, and `CORP`.

## 5. Verify Root & Subpath Deployment Locally

Run the self-contained verification script without symlinks, publishing, or committing binaries:

```bash
node scripts/verify-selfhost-subpath.mjs
```

Optional flags:

- `--browser=chromium|webkit|firefox` (default: `chromium`)
- `--no-hwp` (verify core dual-WASM modules only)
- `--json` (emit machine-readable JSON summary)

The script builds temporary static sites for both `/` and `/vellum/` with `publicDir: false`, copies the real WASM files (verifying zero symlinks via `lstat`), serves them with isolation headers including `304` support, opens `tests/fixtures/korean-sample.pdf` in a dedicated Worker, checks page 1 render and search (`1 / 1`), and asserts every runtime asset request resolves strictly under its configured base path.

For clean-checkout E2E preflight and Playwright server isolation, see [E2E_GUIDE.md](./E2E_GUIDE.md).
