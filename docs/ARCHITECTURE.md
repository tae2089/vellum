# Vellum Architecture & Design Specification

Vellum is a multi-framework, high-performance web document viewer SDK inspired by Apryse WebViewer (PDFTron), built on a **Dual WASM engine (prebuilt PDFium WASM + Rust `vellum_core` WASM) inside a Dedicated Web Worker** and a **Lit Shadow DOM Web Component** UI.

---

## 1. Core Architectural Decisions

| Area                        | Decision                                                                                                                                 | Rationale                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Core Engine**             | **Dual WASM inside Dedicated Web Worker**: prebuilt PDFium (`pdfium.js` + `pdfium.wasm`) + Rust (`vellum_core.mjs` + `vellum_core.wasm`) | Fast reproducible builds tracking latest PDFium binaries while keeping Rust domain/XFDF/search logic isolated in WASM |
| **Threading Model**         | **Dedicated Web Worker + Transferable / `SharedArrayBuffer`**                                                                            | Non-blocking UI thread; ready for multi-worker pool scaling; host apps serve COOP/COEP headers when SAB is enabled    |
| **Document Formats**        | **v1**: PDF + Images (`PNG`, `JPG`, `WebP`) client-side; pluggable `DocumentAdapter` for future Office/HWP                               | Keeps v1 fast and self-contained while preventing format lock-in                                                      |
| **SDK & Framework Support** | Headless `@vellum/core` + Shadow DOM Web Component `@vellum/ui` (Lit) + thin `@vellum/react` & `@vellum/vue` wrappers                    | True multi-framework compatibility with strong CSS/DOM isolation and Slot/`::part()` customization                    |
| **Annotation Model**        | Unified Rust IR + bidirectional **XFDF** (PDFTron-compatible) & **JSON** serialization + **Native PDF Annotation** & **Flatten** export  | Interoperable with existing PDFTron/enterprise workflows and clean web persistence                                    |
| **Asset Loading**           | Self-hosted `assetsPath` (WASM, worker, Korean/CJK fallback fonts, CMaps)                                                                | 100% offline and air-gapped / intranet compatible                                                                     |
| **WASM Build Pipeline**     | Reproducible **Docker** builder + local `emsdk`/`rustup` script                                                                          | Consistent CI/team builds with fast local iteration                                                                   |

---

## 2. Repository Layout

```text
vellum/
├── docs/
│   └── ARCHITECTURE.md
├── crates/
│   ├── vellum-core/       # Pure Rust domain: Document/Page/Annotation IR, XFDF/JSON, Command Stack
│   └── vellum-wasm/       # C ABI FFI staticlib compiled for wasm32-unknown-emscripten
├── native/
│   ├── pdfium_bridge.cpp    # Emscripten C++ entry linking PDFium + Rust staticlib + pthread pool
│   └── build-wasm.sh        # Local emsdk + rustup build script
├── docker/
│   ├── Dockerfile.wasm      # Reproducible Emscripten + Rust + PDFium WASM builder
│   └── build-wasm-docker.sh # Wrapper writing artifacts to packages/core/assets
├── packages/
│   ├── core/                # @vellum/core: Headless SDK, Worker/SAB bridge, DocumentAdapters
│   ├── ui/                  # @vellum/ui: Lit Shadow DOM <vellum-viewer>
│   ├── react/               # @vellum/react: React wrapper
│   └── vue/                 # @vellum/vue: Vue 3 wrapper
└── apps/
    ├── demo-react/          # React + Vite demo with COOP/COEP headers
    └── demo-vue/            # Vue 3 + Vite demo with COOP/COEP headers
```

---

## 3. SharedArrayBuffer & Host Security Headers

Because Vellum executes its Dual-WASM engine inside a Dedicated Web Worker with Transferable buffers and optional `SharedArrayBuffer`, host applications embedding Vellum should serve the page with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

`@vellum/core` exposes `crossOriginIsolated` in `ViewerState` and surfaces structured `VellumError` codes (`ko`/`en` i18n) when required capabilities or headers are unavailable.

---

## 4. Engine & Memory Boundary (Rust + PDFium + JS)

```text
Host App (React / Vue / Angular / Vanilla)
   │
   ▼
@vellum/ui (<vellum-viewer> Shadow DOM, Lit)
   │  (Typed Events & Commands)
   ▼
@vellum/core (Headless TS SDK)
   ├── DocumentManager & ViewportController (Virtual Scroll, Zoom, Rotation)
   ├── ImageDocumentAdapter (PNG/JPG/WebP via createImageBitmap)
   └── PdfDocumentAdapter (assetsPath WASM loader + Dedicated Web Worker Bridge)
          │
          ▼  (postMessage / Transferable / SharedArrayBuffer)
       Dedicated Web Worker
          ├── pdfium.js + pdfium.wasm (prebuilt PDFium 162, _FPDF_*): Page rendering, CJK fonts, Outline, Text, AcroForm, Redaction
          └── vellum_core.mjs + vellum_core.wasm (Rust staticlib): Annotation IR, XFDF/JSON, Undo/Redo, Search index
```

> Note: `native/pdfium_bridge.cpp` is retained as a reference for optional custom single-WASM builds if a self-compiled `libpdfium.a` is ever introduced later.

---

## 5. Self-Hosted Assets (`assetsPath`)

Host apps copy `@vellum/core/assets` to a public static directory (e.g. `/vellum-assets`) and pass `assetsPath: '/vellum-assets'`:

```text
assetsPath/
├── wasm/
│   ├── pdfium.js
│   ├── pdfium.wasm
│   ├── vellum_core.mjs
│   └── vellum_core.wasm
├── fonts/
│   └── NotoSansKR-Regular.otf   # Optional Korean/CJK fallback font
└── cmaps/
```

---

## 6. Implementation Milestones & Roadmap

For development rules, Spec-First workflow, and Definition of Done (DoD) verification gates, see [DEVELOPMENT.md](./DEVELOPMENT.md).

### Vellum v1 (Implemented)

- **Phase 1 — Foundation & Rendering Pipeline** (Done)
  - Cargo + pnpm monorepo, boundary checks, Biome, rustfmt/clippy, GitHub Actions CI
  - Docker + local Emscripten Dual-WASM build pipeline (prebuilt `pdfium.wasm` + Rust `vellum_core.wasm`)
  - `@vellum/core` (`DocumentAdapter`, `ImageDocumentAdapter`, `PdfDocumentAdapter`, Dedicated Web Worker bridge, `VellumEngine`, structured `VellumError`, `ko`/`en` i18n)
  - `@vellum/ui` (`<vellum-viewer>`: virtualized LRU viewport, zoom/fit-width, rotation, thumbnails, outline, dark mode, drag-and-drop)
  - `@vellum/react`, `@vellum/vue`, and COOP/COEP Vite demos; Playwright Korean PDF rendering E2E
- **Phase 2 — Text Layer & Search** (Done)
  - PDFium character bounding boxes → selectable transparent text layer overlay
  - Cross-page keyword search with match highlighting and navigation
- **Phase 3 — Annotations & Serialization** (Done)
  - Highlight, rectangle, ink, and sticky note annotations with Rust-backed Undo/Redo command stack
  - Bidirectional Rust IR ↔ **XFDF** / **JSON** import & export
  - Annotation UI toolbar/layer and Playwright E2E verification
- **Phase 4 — Page Manipulation & Signatures** (Done)
  - Page delete, reorder, rotate, merge PDFs, and `saveDocument()` PDF binary export
  - Draw/upload signature modal (`<vellum-signature-modal>`) with XFDF `<stamp><imagedata>` round-trip
  - Playwright E2E verifying saved PDF reload persistence and signature XFDF round-trip
- **Phase 5 — Permanent Redaction, Accessibility & v1 Docs** (Final verification in progress)
  - Two-stage permanent PDF redaction (`redact` tool → `applyRedactions()` removing intersecting PDF objects and writing filled black rectangles)
  - High-DPI print pipeline (`print-controller.ts`)
  - Keyboard shortcuts (`keyboard-controller.ts`), ARIA polish across toolbars/sidebar/search, and v1 SDK documentation

### Post-v1 Roadmap

- Interactive AcroForm field editing and submission
- Native PDF annotation appearance baking & flattened PDF export
- Sub-object glyph/path clipping inside grouped Form XObjects for finer-grained redaction
- Pluggable `DocumentAdapter` implementations for Office/HWP formats
- Multi-worker rendering pool scaling and streaming/linearized PDF optimization
