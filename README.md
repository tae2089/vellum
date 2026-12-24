# Vellum

A multi-framework, high-performance open-source web document viewer SDK powered by **Dual-WASM (prebuilt PDFium WASM + Rust `vellum_core` WASM) inside a Dedicated Web Worker** and a **Lit Shadow DOM Web Component** UI.

## Architecture Overview

- **Core Engine**: Prebuilt PDFium WASM (`pdfium.js` + `pdfium.wasm`, PDFium 162) paired with Rust (`crates/vellum-core`, `crates/vellum-wasm` → `vellum_core.mjs` + `vellum_core.wasm`).
- **Execution Model**: Dedicated Web Worker with Transferable buffers / `SharedArrayBuffer` so heavy PDF rendering, search, annotation serialization, and redaction never block the UI thread.
- **SDK & UI**: Headless TypeScript SDK (`@vellum/core`), Shadow DOM Web Component (`@vellum/ui` `<vellum-viewer>`), and thin framework wrappers (`@vellum/react`, `@vellum/vue`).

## Vellum v1 Features

- **Document Rendering**: Client-side PDF (with Korean/CJK fonts & outlines) and Images (`PNG`, `JPG`, `WebP`, `GIF`), virtualized viewport with bounded LRU canvas cache (`12–16` pages), zoom/fit-width, rotation, dark mode, and drag-and-drop.
- **Text Layer & Search**: Selectable transparent text overlay and multi-page keyword search with match navigation and highlighting.
- **Annotations & Serialization**: Highlight, rectangle, ink, sticky note, and signature annotations with Rust-backed Undo/Redo command stack and bidirectional **XFDF** / **JSON** import & export.
- **Page Manipulation & Persistence**: Rotate, reorder, delete, merge PDFs, and save modified PDF binaries (`saveDocument()`).
- **Signatures & Redaction**: Draw or upload image signatures with XFDF `<stamp><imagedata>` round-trip; two-stage permanent PDF redaction (`redact` tool → `applyRedactions()`) that strips underlying intersecting PDF objects and overlays black fills.
- **Print, Accessibility & i18n**: High-DPI print pipeline, keyboard shortcuts (`Ctrl/Cmd+F`, `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`/`Ctrl/Cmd+Y`, `Delete`/`Backspace`, `Escape`), ARIA roles/labels, and `ko`/`en` localization bundles.

## Usage

### Web Component (`@vellum/ui`)

```html
<vellum-viewer
  src="/sample.pdf"
  assets-path="/vellum-assets"
  locale="ko"
  theme="light"
></vellum-viewer>
```

### React (`@vellum/react`)

```tsx
import { VellumViewer } from "@vellum/react";

export function App() {
  return <VellumViewer src="/sample.pdf" assetsPath="/vellum-assets" locale="en" />;
}
```

### Vue 3 (`@vellum/vue`)

```vue
<script setup lang="ts">
import { VellumViewer } from "@vellum/vue";
</script>

<template>
  <VellumViewer src="/sample.pdf" assets-path="/vellum-assets" locale="en" />
</template>
```

### Headless SDK (`@vellum/core`)

```ts
import { VellumEngine } from "@vellum/core";

const engine = new VellumEngine({ assetsPath: "/vellum-assets", locale: "en" });
const doc = await engine.load("/sample.pdf");
const matches = await engine.search("Vellum");
const savedBytes = await engine.saveDocument();
```

## Monorepo Packages

| Package / Crate      | Description                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `crates/vellum-core` | Pure Rust domain IR (documents, pages, annotations), XFDF/JSON serialization, Undo/Redo stack  |
| `crates/vellum-wasm` | C ABI FFI staticlib compiled for `wasm32-unknown-emscripten` (`vellum_core.wasm`)              |
| `@vellum/core`       | Headless TS SDK, `DocumentAdapter`, Dedicated Web Worker bridge, `VellumEngine`, i18n & errors |
| `@vellum/ui`         | Lit Shadow DOM `<vellum-viewer>` component, controllers, ARIA & keyboard shortcuts             |
| `@vellum/react`      | Thin React wrapper around `<vellum-viewer>`                                                    |
| `@vellum/vue`        | Thin Vue 3 wrapper around `<vellum-viewer>`                                                    |

## Host Security Headers (`SharedArrayBuffer`)

When enabling `SharedArrayBuffer` in host applications, serve the page with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

## Quick Start

```bash
# Install workspace dependencies
pnpm install

# Run full mechanical verification (boundaries, Biome, rustfmt/clippy, tests, build, typecheck)
pnpm verify

# Run Playwright E2E tests (chromium / webkit)
pnpm exec playwright test --project=chromium --project=webkit

# Run demo apps (with COOP/COEP headers)
pnpm dev:react
pnpm dev:vue

# Build Dual-WASM artifacts via Docker (not committed to Git)
pnpm build:wasm:docker
```

## Documentation

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System architecture, Dual-WASM boundaries, v1 status & post-v1 roadmap
- [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) — Development workflow, layer boundaries, mechanical verification & DoD

## License

[MIT](./LICENSE)
