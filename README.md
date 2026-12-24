# Vellum

A multi-framework, high-performance open-source web document viewer SDK powered by **Rust + PDFium multi-threaded Emscripten WASM** and a **Lit Shadow DOM Web Component** UI.

## Architecture Overview

- **Core Engine**: Rust (`crates/vellum-core`, `crates/vellum-wasm`) + PDFium C++ (`native/pdfium_bridge.cpp`) compiled into a single Emscripten WASM module.
- **Execution Model**: Dedicated Web Worker + `SharedArrayBuffer` + Emscripten pthreads (`-pthread`) for non-blocking rendering and parallel processing.
- **SDK & UI**: Headless TypeScript SDK (`@vellum/core`), Shadow DOM Web Component (`@vellum/ui` `<vellum-viewer>`), and thin framework wrappers (`@vellum/react`, `@vellum/vue`).

## Monorepo Packages

| Package / Crate      | Description                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `crates/vellum-core` | Pure Rust domain IR (documents, pages, annotations), XFDF/JSON serialization, command stack |
| `crates/vellum-wasm` | C ABI FFI staticlib compiled for `wasm32-unknown-emscripten`                                |
| `@vellum/core`       | Headless TS SDK, `DocumentAdapter`, Dedicated Web Worker bridge, viewport/state controller  |
| `@vellum/ui`         | Lit Shadow DOM `<vellum-viewer>` component                                                  |
| `@vellum/react`      | Thin React wrapper around `<vellum-viewer>`                                                 |
| `@vellum/vue`        | Thin Vue 3 wrapper around `<vellum-viewer>`                                                 |

## Host Security Headers (`SharedArrayBuffer`)

Because Vellum runs PDFium/Rust WASM with Emscripten pthreads on `SharedArrayBuffer`, host applications must serve:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

## Quick Start

```bash
# Install workspace dependencies
pnpm install

# Run full mechanical verification (boundaries, Biome, rustfmt/clippy, typecheck, tests, build)
pnpm verify

# Run demo apps (with COOP/COEP headers)
pnpm dev:react
pnpm dev:vue

# Build unified Rust + PDFium WASM engine via Docker
pnpm build:wasm:docker
```

## Documentation

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System architecture & milestones
- [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) — Development workflow, layer boundaries, mechanical verification & DoD

## License

[MIT](./LICENSE)
