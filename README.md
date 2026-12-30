# Vellum

[![CI](https://github.com/tae2089/vellum/actions/workflows/ci.yml/badge.svg)](https://github.com/tae2089/vellum/actions/workflows/ci.yml)
[![Security Audit](https://github.com/tae2089/vellum/actions/workflows/security-audit.yml/badge.svg)](https://github.com/tae2089/vellum/actions/workflows/security-audit.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

An open-source, multi-framework web document viewer SDK powered by **Dual-WASM (PDFium + Rust `vellum_core`) inside a Dedicated Web Worker** and a **Lit Shadow DOM Web Component** UI.

Render, search, annotate, verify, redact, and edit PDF, HWP/HWPX, and Office documents entirely on the client side with zero server round-trips.

![Vellum Document Viewer Demo](./docs/assets/demo-viewer.png)

## Highlights

- **Client-side Dual-WASM Engine**: Runs PDFium and pure-Rust `vellum_core` WASM asynchronously in a Dedicated Web Worker—keeping the UI thread responsive and working without COOP/COEP headers by default.
- **Multi-format in One SDK**: Native adapters for PDF, HWP 5.0 / HWPX / HML, DOCX / XLSX / PPTX, TIFF, email (`.eml` / `.msg`), and raster images, plus lazy-loadable DXF (CAD) and DICOM plugins.
- **Annotations, Forms & Editing**: Threaded review comments, stamps, watermarks, measurements, Undo/Redo, XFDF/JSON import & export, AcroForm editing/building, PDF text/image editing, page manipulation, and searchable PDF OCR.
- **Enterprise Security & Compliance**: Pure-Rust CMS/X.509 signature verification with PAdES-LTV hooks, PDF 1.7/2.0 encryption (AES-128/256), permanent redaction, PDF/A & PDF/UA validation, strict CSP (no `'unsafe-eval'`), and optional sandboxed iframe isolation.
- **Multi-framework UI & Accessibility**: Shadow DOM `<vellum-viewer>` and split-view `<vellum-workspace>` components with thin wrappers for React, Vue, Angular, and Svelte, keyboard shortcuts, ARIA labels, and `ko`/`en` localization.

## Supported Formats

| Format                    | View & Search | Notes                                                                                                                                           |
| ------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **PDF**                   | Yes           | CJK/Korean fonts, Range streaming, high-zoom tiling, annotations, AcroForm, signatures, encryption, redaction, PDF/A & PDF/UA checks            |
| **HWP 5.0 / HWPX / HML**  | Yes           | Powered by MIT [`@rhwp/core`](https://github.com/edwardkim/rhwp) in a lazy-loaded Web Worker; supports editing, encrypted export, and HWP → PDF |
| **DOCX / XLSX / PPTX**    | Yes           | Streaming Rust WASM OOXML parsers, charts/OMML math, multi-sheet grids, slides, and DOCX inline editing / PDF export                            |
| **TIFF / Email / Images** | Yes           | Multi-page TIFF, RFC 5322 `.eml` MIME (`.msg` fallback), PNG / JPG / WebP / GIF                                                                 |
| **DXF (CAD) / DICOM**     | Plugin        | Lazy-loadable reference adapters ([docs/PLUGIN_ADAPTERS.md](./docs/PLUGIN_ADAPTERS.md))                                                         |

## Usage

### Web Component (`@vellum-sdk/ui`)

```html
<vellum-viewer
  src="/sample.pdf"
  assets-path="/vellum-assets"
  custom-font-url="/custom-fonts"
  locale="ko"
  theme="light"
></vellum-viewer>
```

### React (`@vellum-sdk/react`)

```tsx
import { VellumViewer } from "@vellum-sdk/react";

export function App() {
  return <VellumViewer src="/sample.pdf" assetsPath="/vellum-assets" locale="en" />;
}
```

### Vue 3 (`@vellum-sdk/vue`)

```vue
<script setup lang="ts">
import { VellumViewer } from "@vellum-sdk/vue";
</script>

<template>
  <VellumViewer src="/sample.pdf" assets-path="/vellum-assets" locale="en" />
</template>
```

### Angular & Svelte

Import `VellumViewer` from `@vellum-sdk/angular` (standalone selector `ng-vellum-viewer`) or `@vellum-sdk/svelte` (`bind:this` handle). See [docs/viewer-reference.md](./docs/viewer-reference.md) for complete examples.

### Headless SDK (`@vellum-sdk/core`)

```ts
import { VellumEngine } from "@vellum-sdk/core";

const engine = new VellumEngine({ assetsPath: "/vellum-assets", locale: "en" });
const doc = await engine.load("/sample.pdf");
const matches = await engine.search("Vellum");
const savedBytes = await engine.saveDocument();
```

For multi-tab split-view `<vellum-workspace>`, custom toolbars (`hideBars`), domain link filtering, security defaults, diagnostic summaries, and Bates numbering checks, see **[docs/HOST_RECIPES.md](./docs/HOST_RECIPES.md)**.

## Architecture & Packages

| Package / Crate       | Description                                                                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/vellum-core`  | Pure Rust domain IR, XFDF/JSON, Undo/Redo, inverted-index/regex search, OOXML/CAD/DICOM streaming parsers, CMS/X.509 signature verification, PDF crypto, and redaction |
| `crates/vellum-wasm`  | C ABI FFI staticlib compiled for `wasm32-unknown-emscripten` (`vellum_core.wasm`)                                                                                      |
| `@vellum-sdk/core`    | Headless TS SDK, `DocumentAdapter`, Dedicated Web Worker bridge, `VellumEngine`, i18n, and errors                                                                      |
| `@vellum-sdk/ui`      | Lit Shadow DOM `<vellum-viewer>` and `<vellum-workspace>` components, controllers, ARIA, and keyboard shortcuts                                                        |
| `@vellum-sdk/react`   | Thin React wrapper around `@vellum-sdk/ui`                                                                                                                             |
| `@vellum-sdk/vue`     | Thin Vue 3 wrapper around `@vellum-sdk/ui`                                                                                                                             |
| `@vellum-sdk/angular` | Standalone Angular 21 and 22 components                                                                                                                                |
| `@vellum-sdk/svelte`  | Svelte 5 components                                                                                                                                                    |

### Host Security Headers (Optional)

Vellum runs in **`Transferable` mode by default** and works on standard **Non-COOP/COEP** hosts. Only if you opt into `SharedArrayBuffer` acceleration (`requireCrossOriginIsolated: true`), serve the page with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

## Local Development

```bash
# Install workspace dependencies
pnpm install

# Run full mechanical verification (boundaries, Biome, rustfmt/clippy, tests, build, typecheck)
pnpm verify

# Run Playwright E2E tests (chromium / webkit)
pnpm exec playwright test --project=chromium --project=webkit

# Run demo apps
pnpm dev:react
pnpm dev:vue

# Build Dual-WASM artifacts via Docker (not committed to Git)
pnpm build:wasm:docker

# Sync @rhwp/core HWP WASM assets (rhwp.js + rhwp_bg.wasm) into self-hosted wasm/ folders
pnpm sync:rhwp
```

## Documentation

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System architecture, Dual-WASM boundaries, and roadmap
- [docs/viewer-reference.md](./docs/viewer-reference.md) — Component API reference across Web Component, React, Vue, Angular, and Svelte
- [docs/HOST_RECIPES.md](./docs/HOST_RECIPES.md) — Workspace options, custom controls (`hideBars`), link filtering, security defaults, and diagnostics
- [docs/SECURITY.md](./docs/SECURITY.md) — Strict CSP, asset integrity, SSRF policy, and sandboxed iframe isolation
- [docs/SELF_HOSTING.md](./docs/SELF_HOSTING.md) — Self-hosting WASM, fonts, and worker assets
- [docs/BENCHMARKS.md](./docs/BENCHMARKS.md) — 500-page & 20.6 MB PDF performance baseline (`pnpm bench:pdf`)
- [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) — Development workflow, layer boundaries, and mechanical verification
- [docs/MIGRATION.md](./docs/MIGRATION.md) & [docs/wrapper-migration.md](./docs/wrapper-migration.md) — Migration guides
- [docs/PLUGIN_ADAPTERS.md](./docs/PLUGIN_ADAPTERS.md) — Custom, CAD (DXF), and DICOM adapters
- [docs/CONTENT_EDITING.md](./docs/CONTENT_EDITING.md) — PDF text editing behavior and host responsibilities
- [docs/PDF_COMPLIANCE.md](./docs/PDF_COMPLIANCE.md) — PDF/A and PDF/UA validation coverage

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) for local setup, architecture boundaries, and the pull request verification workflow, and follow our [Code of Conduct](./CODE_OF_CONDUCT.md).

## License & Third-Party Attribution

- [MIT](./LICENSE)
- HWP 5.0 / HWPX / HML rendering engine: [`@rhwp/core`](https://github.com/edwardkim/rhwp) (MIT License, Copyright Edward Kim). "한글", "한컴", "HWP", "HWPX" are registered trademarks of Hancom Inc.
