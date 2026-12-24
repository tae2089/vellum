# Vellum Architecture & Design Specification

Vellum is a multi-framework, high-performance web document viewer SDK inspired by Apryse WebViewer (PDFTron), built on a unified **Rust + PDFium multi-threaded Emscripten WASM** engine and a **Lit Shadow DOM Web Component** UI.

---

## 1. Core Architectural Decisions

| Area                        | Decision                                                                                                                                | Rationale                                                                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Core Engine**             | Rust (`vellum-core` + `vellum-wasm`) + PDFium (C++) linked into a **single Emscripten WASM module**                                     | Zero-copy shared memory between Rust state/annotations and PDFium rendering; full CJK/Korean font and complex PDF spec compliance         |
| **Threading Model**         | **Dedicated Web Worker + SharedArrayBuffer + Emscripten pthreads** (`-pthread`)                                                         | Non-blocking UI thread with maximum parallel throughput for page rendering, search, and redaction; host apps must serve COOP/COEP headers |
| **Document Formats**        | **v1**: PDF + Images (`PNG`, `JPG`, `WebP`) client-side; pluggable `DocumentAdapter` for future Office/HWP                              | Keeps v1 fast and self-contained while preventing format lock-in                                                                          |
| **SDK & Framework Support** | Headless `@vellum/core` + Shadow DOM Web Component `@vellum/ui` (Lit) + thin `@vellum/react` & `@vellum/vue` wrappers                   | True multi-framework compatibility with strong CSS/DOM isolation and Slot/`::part()` customization                                        |
| **Annotation Model**        | Unified Rust IR + bidirectional **XFDF** (PDFTron-compatible) & **JSON** serialization + **Native PDF Annotation** & **Flatten** export | Interoperable with existing PDFTron/enterprise workflows and clean web persistence                                                        |
| **Asset Loading**           | Self-hosted `assetsPath` (WASM, worker, Korean/CJK fallback fonts, CMaps)                                                               | 100% offline and air-gapped / intranet compatible                                                                                         |
| **WASM Build Pipeline**     | Reproducible **Docker** builder + local `emsdk`/`rustup` script                                                                         | Consistent CI/team builds with fast local iteration                                                                                       |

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

Because the unified WASM engine runs with Emscripten pthreads on `SharedArrayBuffer`, any host application embedding Vellum must serve the page with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

`@vellum/core` checks `self.crossOriginIsolated` at startup and emits a clear diagnostic error if the headers are missing.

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
          │  (Single Emscripten WASM Module + SharedArrayBuffer pthreads)
          ▼
       native/pdfium_bridge.cpp
          ├── PDFium (FPDF_*): Page rendering, CJK fonts, Outline, Text, AcroForm, Redaction
          └── crates/vellum-wasm (Rust staticlib): Annotation IR, XFDF/JSON, Undo/Redo, Search index
```

---

## 5. Self-Hosted Assets (`assetsPath`)

Host apps copy `@vellum/core/assets` to a public static directory (e.g. `/vellum-assets`) and pass `assetsPath: '/vellum-assets'`:

```text
assetsPath/
├── wasm/
│   ├── vellum_engine.js
│   ├── vellum_engine.wasm
│   └── vellum_engine.worker.js
├── fonts/
│   └── NotoSansKR-Regular.otf   # Optional Korean/CJK fallback font
└── cmaps/
```

---

## 6. Implementation Milestones (Vertical Slices)

For development rules, Spec-First workflow, and Definition of Done (DoD) verification gates, see [DEVELOPMENT.md](./DEVELOPMENT.md).

- **Phase 1 — Foundation & Rendering Pipeline**
  - Cargo + pnpm monorepo, SSD-local `.cache` config
  - Docker + local Emscripten (`libpdfium.a` + `libvellum_wasm.a`) unified WASM build pipeline (verify `atomics`/`pthreads` support in prebuilt PDFium archive)
  - `@vellum/core` (`DocumentAdapter`, `ImageDocumentAdapter`, `PdfDocumentAdapter`, Dedicated Web Worker bridge, `ViewerEngine`)
  - `@vellum/ui` (`<vellum-viewer>`: virtualized page viewport, zoom/fit, rotation, thumbnails, outline, print, dark mode, drag-and-drop)
  - `@vellum/react`, `@vellum/vue`, and COOP/COEP Vite demos
  - Playwright E2E verification of Korean PDF rendering in browser (gate before Phase 2)
- **Phase 2 — Text Layer & Search**
  - PDFium character bounding boxes → selectable transparent text layer overlay
  - Multi-threaded keyword search across pages with highlight navigation
- **Phase 3 — Annotations & Serialization**
  - Highlight, underline, strikethrough, ink, shapes, sticky notes/comments
  - Rust IR ↔ XFDF / JSON bidirectional serialization
  - Export PDF with native annotations or flattened appearance streams
- **Phase 4 — Page Manipulation, AcroForm & Signatures**
  - Page delete, reorder, rotate-save, merge/split
  - Interactive AcroForm fields & signature pad / image signature placement
- **Phase 5 — Permanent Redaction & Polish**
  - Two-stage Redaction (mark redaction annotations → permanently strip underlying text/vector/image content)
  - High-DPI print pipeline, accessibility, API docs, bundle optimization
