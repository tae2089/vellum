# Vellum Architecture & Design Specification

Vellum is a multi-framework, high-performance web document viewer SDK inspired by Apryse WebViewer (PDFTron), built on a **Dual WASM engine (prebuilt PDFium WASM + Rust `vellum_core` WASM) inside a Dedicated Web Worker** and a **Lit Shadow DOM Web Component** UI.

---

## 1. Core Architectural Decisions

| Area                        | Decision                                                                                                                                 | Rationale                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Core Engine**             | **Dual WASM inside Dedicated Web Worker**: prebuilt PDFium (`pdfium.js` + `pdfium.wasm`) + Rust (`vellum_core.mjs` + `vellum_core.wasm`) | Fast reproducible builds tracking latest PDFium binaries while keeping Rust domain/XFDF/search logic isolated in WASM |
| **Threading Model**         | **Dedicated Web Worker + Transferable / `SharedArrayBuffer`**                                                                            | Non-blocking UI thread; ready for multi-worker pool scaling; host apps serve COOP/COEP headers when SAB is enabled    |
| **Document Formats**        | PDF + **HWP 5.0/HWPX/HML** (lazy Worker `@rhwp/core`) + **DOCX** (`OfficeDocumentAdapter`) + Images (`PNG`, `JPG`, `WebP`, `GIF`)        | Keeps PDF-only apps lightweight while delivering full Korean HWP layout fidelity via MIT `@rhwp/core`                 |
| **SDK & Framework Support** | Headless `@vellum-sdk/core` + Shadow DOM Web Component `@vellum-sdk/ui` (Lit) + generated React, Vue, Angular and Svelte wrappers                | True multi-framework compatibility with strong CSS/DOM isolation and Slot/`::part()` customization                    |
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
│   ├── core/                # @vellum-sdk/core: Headless SDK, Worker/SAB bridge, DocumentAdapters
│   ├── ui/                  # @vellum-sdk/ui: Lit Shadow DOM <vellum-viewer>
│   ├── react/               # @vellum-sdk/react: React wrapper
│   ├── viewer-contract/     # Build-only component API
│   ├── angular/             # Generated standalone components
│   ├── svelte/              # Generated Svelte components
│   └── vue/                 # @vellum-sdk/vue: Vue 3 wrapper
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

`@vellum-sdk/core` exposes `crossOriginIsolated` in `ViewerState` and surfaces structured `VellumError` codes (`ko`/`en` i18n) when required capabilities or headers are unavailable.

---

## 4. Engine & Memory Boundary (Rust + PDFium + JS)

```text
Host App (React / Vue / Angular / Vanilla)
   │
   ▼
@vellum-sdk/ui (<vellum-viewer> Shadow DOM, Lit)
   │  (Typed Events & Commands)
   ▼
@vellum-sdk/core (Headless TS SDK)
   ├── DocumentManager & ViewportController (Virtual Scroll, Zoom, Rotation)
   ├── ImageDocumentAdapter (PNG/JPG/WebP via createImageBitmap)
   ├── HwpWasmDocumentAdapter (lazy Dedicated Web Worker → @rhwp/core SVG→Canvas, text layout, search)
   ├── DocxDocumentAdapter (modular OOXML parser, CJK/Latin layout, Canvas renderer, outline, links, comments)
   ├── OfficeDocumentAdapter (ZIP + HWPX Node fallback)
   └── PdfDocumentAdapter (assetsPath WASM loader + Dedicated Web Worker Bridge)
          │
          ▼  (postMessage / Transferable / SharedArrayBuffer)
       Dedicated Web Worker
          ├── pdfium.js + pdfium.wasm (prebuilt PDFium 162, _FPDF_*): Page & clipped-tile rendering, FX_FILEAVAIL streaming, CJK fonts, Outline, Text, AcroForm & Form Builder, Searchable PDF (3 Tr), Redaction
          └── vellum_core.mjs + vellum_core.wasm (Rust staticlib): Annotation IR, XFDF/JSON, Undo/Redo, inverted-index/regex search, HWPX/DOCX IR, CMS/PKCS#7 RSA/ECDSA & X.509 signature verification, content-stream redaction
```

> Note: `native/pdfium_bridge.cpp` is retained as a reference for optional custom single-WASM builds if a self-compiled `libpdfium.a` is ever introduced later.

---

## 5. Self-Hosted Assets (`assetsPath`)

Host apps copy `@vellum-sdk/core/assets` to a public static directory (e.g. `/vellum-assets`) and pass `assetsPath: '/vellum-assets'`:

```text
assetsPath/
├── wasm/
│   ├── pdfium.js
│   ├── pdfium.wasm
│   ├── vellum_core.mjs
│   ├── vellum_core.wasm
│   ├── rhwp.js                  # Copied via pnpm sync:rhwp (MIT @rhwp/core)
│   └── rhwp_bg.wasm             # Lazy-loaded only when opening HWP/HWPX/HML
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
  - `@vellum-sdk/core` (`DocumentAdapter`, `ImageDocumentAdapter`, `PdfDocumentAdapter`, Dedicated Web Worker bridge, `VellumEngine`, structured `VellumError`, `ko`/`en` i18n)
  - `@vellum-sdk/ui` (`<vellum-viewer>`: virtualized LRU viewport, zoom/fit-width, rotation, thumbnails, outline, dark mode, drag-and-drop)
  - `@vellum-sdk/react`, `@vellum-sdk/vue`, and COOP/COEP Vite demos; Playwright Korean PDF rendering E2E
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
- **Phase 5 — Permanent Redaction, Accessibility & v1 Docs** (Done)
  - Two-stage permanent PDF redaction (`redact` tool → `applyRedactions()` removing intersecting PDF objects and writing filled black rectangles)
  - High-DPI print pipeline (`print-controller.ts`), keyboard shortcuts (`keyboard-controller.ts`), ARIA polish, and SDK documentation
- **Phase 6 — URL Loading Options, Password PDF & HTTP Range Streaming** (Done)
  - `LoadDocumentOptions` (`headers`, `credentials`, `signal`, `password`, `enableRangeStreaming`, `rangeChunkSize`, `onProgress`) and `document-loader.ts` (`HEAD` + HTTP `206` Range chunked download with automatic streaming `GET` fallback)
  - `_FPDF_GetLastError() === 4` (`INVALID_PASSWORD`) detection, `<vellum-password-modal>`, and download progress bar
- **Phase 7 — AcroForm Editing, Expanded Annotations & Native PDF / Flatten Export** (Done)
  - Worker AcroForm extraction/update (`pdfium-forms.ts` with `_FORM_OnAfterLoadPage`/`_FORM_OnBeforeClosePage` and `FS_RECTF` normalization) + `<div class="form-layer">` interactive overlay
  - Expanded annotations (`underline`, `strikeOut`, `freeText`) and non-destructive cloned-doc `saveDocument({ includeAnnotations, flatten })` (`pdfium-annot-export.ts`)
- **Phase 8 — Viewer Layout Modes, PDF Links, Page Split/Extract & Precision Redaction** (Done)
  - `ViewMode` (`continuous` / `single` / `facing`), `Fit Page`, clickable PDF links (`pdfium-links.ts` + `link-layer.ts`), page extraction (`extractPages`), bulk search redaction (`redactSearchMatches`), and recursive Form XObject child object redaction

### Completed Post-v1 Expansion (`Phases 9–21`)

- **Phase 9 — `v0.1.0` Stabilization & Release** (Done)
  - 120-page LRU stress Playwright E2E, `<canvas width="0" height="0">` backing-store optimization (~21 MB saved), `CHANGELOG.md`, and `v0.1.0` GitHub Release
- **Phase 10 — Rust Inverted-Index & Regex Search Engine** (Done)
  - `crates/vellum-core/src/{mini_regex,search_index}.rs` + `search_ffi.rs` (`_vellum_rs_index_*`)
  - `search-index-bridge.ts` and `SearchOptions` (`wholeWord`, `regex`)
- **Phase 11 — Rust HWPX/DOCX Parser & `OfficeDocumentAdapter`** (Done)
  - `crates/vellum-core/src/office.rs` + `office_ffi.rs` (`_vellum_rs_parse_office_xml`)
  - `packages/core/src/adapters/{office-zip,office-adapter}.ts` registered in `VellumEngine`
- **Phase 12 — Rust PDF Digital Signature Verification & Content-Stream Redaction** (Done)
  - Zero-dependency FIPS 180-4 SHA-256 (`sha256.rs`), `/ByteRange` + `/Contents` PKCS#7 structural verifier (`signature_verify.rs`), and `BT ... ET` literal-string precision redactor (`content_stream.rs`)
  - `security_ffi.rs`, `security-bridge.ts`, and `VellumEngine.verifySignatures()` Worker RPC

- **Phase 13 — Dedicated Worker HWP 5.0 / HWPX / HML Engine (`@rhwp/core`, MIT)** (Done)
  - `scripts/sync-rhwp-assets.mjs` (`pnpm sync:rhwp`) copying untracked `rhwp.js`/`rhwp_bg.wasm` into `assets/wasm/`
  - Rule 3 & Rule 5 boundary isolation for `rhwp.js`/`rhwp_bg.wasm`
  - `packages/core/src/worker/{hwp-protocol,hwp-runtime,hwp-worker,hwp-worker-client}.ts` + `HwpWasmDocumentAdapter` (`SVG → <canvas>`, `OffscreenCanvas` `measureTextWidth`, `INVALID_PASSWORD`, `setRenderCacheLimit(12)`, text layer & search)
  - Real binary HWP 5.0 fixture (`tests/fixtures/korean-sample.hwp`) and Playwright E2E (`tests/e2e/hwp-viewer.spec.ts`)

- **Phase 14 — Search Options & Signature Verification UI** (Done)
  - `Whole Word` / `Regex` accessible search bar toggles (`aria-pressed`, `ko`/`en` i18n) and toolbar digital signature verification badge + SHA-256 details panel (`signature-status.ts`)
- **Phase 15 — PDFTron-grade Rich DOCX Engine** (Done)
  - Modular OOXML suite (`packages/core/src/adapters/docx/{docx-types,docx-xml,docx-parser,docx-layout,docx-renderer,docx-adapter}.ts`) with zero new dependencies
  - Styles, inline formatting (`b`/`i`/`u`/`strike`/`sz`/`color`/`highlight`), lists, shaded/merged tables (`gridSpan`/`shd`), embedded PNG/JPEG images (`createImageBitmap`), headers/footers (`PAGE`/`NUMPAGES`), clickable hyperlinks, Word comments mapped to sticky notes, outline navigation, dynamic CJK/Latin wrapping & pagination, and Playwright E2E (`docx-viewer.spec.ts`)
- **Phase 16 — PDFTron-style `fonts.json` Manifest & On-Demand WebFont Loader** (Done)
  - `packages/core/src/fonts/{font-manifest,font-loader}.ts`: `fontList` + `exact`/`wildcard`/`regex` `matchPatterns` + `DEFAULT_KOREAN_FONT_PATTERNS`, lazy per-document font fetching & caching, graceful 404/decode fallback
  - Integrated into `DocxDocumentAdapter` (`FontFace` + Canvas font stack), `HwpWasmDocumentAdapter` (SVG font extraction + base64 `@font-face` injection), and `<vellum-viewer>` (`custom-font-url`, `disable-browser-font-substitution`)
  - Playwright E2E (`tests/e2e/custom-fonts.spec.ts`) verifying on-demand fetch and unused font exclusion across DOCX and HWP
- **Phase 17 — Annotation Review Panel, Stamps/Watermarks & Collaboration Hooks** (Done)
  - Rust IR/XFDF extended with `AnnotationStatus`, `in_reply_to`, `Stamp`, `Watermark`, `Arrow`, `Cloud`, `Polygon`, `Callout` (`crates/vellum-core/tests/xfdf_extended.rs`)
  - Sidebar **Comments** review panel (`annotation-review-panel.ts`), preset stamps/watermarks/shapes (`annotation-presets.ts`, `annotation-shapes.ts`), permission helpers & `AnnotationCollabBridge` (`collaboration.ts`), and Playwright E2E (`annotation-review.spec.ts`)
- **Phase 18 — XLSX / PPTX Office Adapters & DOCX Advanced Layout** (Done)
  - Zero-dependency `XlsxDocumentAdapter` (`packages/core/src/adapters/xlsx/`) and `PptxDocumentAdapter` (`packages/core/src/adapters/pptx/`), extracted `default-adapters.ts`
  - DOCX advanced layout (`docx-notes.ts`, `docx-table-layout.ts`, `docx-wrap.ts`): `vMerge`, multi-column sections, footnotes/endnotes, floating image wrap, basic shapes, and client-side PDF 1.4 export (`docx-pdf-export.ts`)
  - Playwright E2E (`tests/e2e/office-suite.spec.ts`) covering XLSX, PPTX, and DOCX→PDF reload
- **Phase 19 — Large-Scale & High-Zoom Rendering** (Done)
  - High-zoom viewport tile scheduler & bounded `TileLruCache` (`packages/core/src/tile-scheduler.ts`)
  - Priority `PdfWorkerPool` with cancellation & single-worker fallback (`packages/core/src/worker/worker-pool.ts`)
  - HTTP `206` Range sparse chunk reader with `/Linearized` detection & full-GET fallback (`packages/core/src/range-chunk-reader.ts`)
  - Multi-tab & side-by-side Split View `<vellum-workspace>` (`packages/ui/src/components/vellum-workspace.ts`) and Playwright E2E (`workspace-split.spec.ts`)
- **Phase 20 — Document Diff, OCG Layers, Attachments & Measurement Tools** (Done)
  - LCS semantic text diff + RGBA visual pixel heatmap (`document-diff.ts`) and `<vellum-diff-viewer>` (Side-by-Side / Overlay)
  - PDF `/OCProperties` / `/OCGs` layer extractor, `PdfLayerController`, `/OFF` toggle helper (`pdf-layers.ts`) and `<vellum-layer-panel>`
  - PDF `/Filespec` + `/EmbeddedFile` extractor (`pdf-attachments.ts`) and `<vellum-attachment-panel>` Blob download UI
  - Distance / Perimeter / Polygon Area (shoelace) + scale calibration + JSON/XFDF export (`measurement.ts`) and `<vellum-measurement-layer>` SVG overlay
  - Content Edit architecture analysis (`docs/CONTENT_EDIT_FEASIBILITY.md`) and Playwright E2E (`phase20-tools.spec.ts`)
- **Phase 21 — X.509 Trust Chain, PDF Encryption Save, Multi-Signer Workflow & OCR Plugin** (Done)
  - Zero-dependency Rust ASN.1 DER X.509 parser & CA chain/LTV evaluator (`crates/vellum-core/src/x509.rs`), integrated into `signature_verify.rs` and `signature-status.ts`
  - Pure-TS PDF 1.7 RC4-128 Standard Security Handler (`pdf-crypto.ts`, `pdf-encryption.ts`), Worker `saveDocument({ encryption })` wiring, and `<vellum-encryption-dialog>`
  - Multi-signer sequential/parallel workflow (`signer-workflow.ts` + `Pkcs7SignerHook`) and `<vellum-signer-workflow-panel>`
  - Swappable `OcrProvider` plugin interface, overlap-deduped text-layer merge, and merged search (`ocr.ts`) + Playwright E2E (`phase21-security-ocr.spec.ts`)
- **Phase 22–25 — Cryptographic CMS/AES-256, Tile/Streaming, Form Builder/OCR, Content Edit & Compliance** (Done)
  - Phase 22: Pure-Rust CMS RSA/ECDSA verification (`cms_parse.rs`, `cms_verify.rs`), OCSP/CRL/TSA LTV hooks (`signature-ltv.ts`), AES-128 & PDF 2.0 AES-256 (`pdf-aes-crypto.ts`)
  - Phase 23: Clip-based `renderTile` (`pdfium-tile.ts`), `ProgressivePdfLoader` + `FX_FILEAVAIL` (`pdfium-avail.ts`), `<vellum-tools-hub>`
  - Phase 24: `FormBuilderController` (`form-builder.ts`), XFA read-only parser (`xfa-parser.ts`), `<vellum-form-builder>`, `LazyWasmOcrProvider` + `3 Tr` Searchable PDF (`searchable-pdf.ts`)
  - Phase 25: PDFium text/image edit (`pdfium-content-edit.ts`, `pdfium-image-edit.ts`, `<vellum-content-edit-overlay>`), Rust PDF/A & PDF/UA validator (`compliance.rs`, `packages/core/src/compliance.ts`), `optimizePdfBytes` (`pdf-optimizer.ts`) + Playwright E2E (`phase25-content-edit-compliance.spec.ts`)
- **Phase 26 — Office Charts/OMML, DOCX Inline Editor, TIFF/Email & CAD/DICOM Plugins** (Done)
  - OOXML charts/OMML/conditional formatting/preset shapes (`office-charts-omml.ts`), DOCX round-trip serializer & `<vellum-docx-editor-overlay>`, built-in `TiffDocumentAdapter` & `EmailDocumentAdapter`, lazy-loaded `DxfCadDocumentAdapter` / `DicomDocumentAdapter` (`docs/PLUGIN_ADAPTERS.md`), and Playwright E2E (`phase26-office-formats.spec.ts`)
- **Phase 27 — PDF Fidelity: Rich Flattening, PAdES Signing & Deep Optimizer** (Done)
  - Rich annotation appearance flattening (`pdfium-annot-appearance.ts`: raster signature/stamp image objects, arrowheads, scalloped Bezier cloud arcs, CJK fallback), incremental PAdES/PKCS#7 signature embedding with external signer hook (`pdf-signing.ts`, `VellumEngine.signDocument`), SHA-256 stream deduplication & reachability GC (`pdf-optimizer-gc.ts`, `pdf-optimizer.ts`), and Playwright E2E (`phase27-pdf-fidelity.spec.ts`)
- **Phase 28 — Enterprise UX: Mobile/Stylus, Modular UI Customization & WCAG 2.1 AA** (Done)
  - Touch gesture controller (`touch-gesture-controller.ts`), responsive styles (`responsive-styles.ts`), pen `PointerEvent.pressure` ink capture, split viewer lifecycle helpers (`annotation-filter.ts`, `viewer-annot-lifecycle.ts`, `viewer-host-actions.ts`)
  - Modular UI customization registry (`ui-customization.ts`): `disabledElements`, `registerHeaderItem`, `registerCustomPanel`, `toggleCustomPanel` on `<vellum-viewer>`
  - WCAG 2.1 AA accessibility (`a11y-controller.ts`): modal focus trap & Escape restore on `password-modal.ts`/`signature-modal.ts`, roving `role="tab"` navigation on `viewer-sidebar.ts`, polite `aria-live` `.sr-only` status region (`viewer-shell.ts`), `ko`/`en` a11y i18n keys (`a11yStatusRegion`, `a11yDialogEscapeHint`), and Playwright E2E (`phase28-enterprise-ux.spec.ts`)
- **Phase 29 — Advanced Extensions: PDF/A-2b Converter, Safe AcroForm JS, Rich DOCX & CAD/DICOM** (Done)
  - `convertToPdfA2b` (`packages/core/src/pdfa-converter.ts`): injects XMP `pdfaid:part="2"`/`conformance="B"`, sRGB `/OutputIntents` (`/GTS_PDFA1`), `/MarkInfo << /Marked true >>`, `/Lang`, and strips `/Encrypt` & JavaScript actions
  - Zero-`eval` AcroForm JS sandbox (`packages/core/src/acroform-js.ts`): `AFSimple_Calculate`, `AFNumber_Format`, `AFPercent_Format`, `AFRange_Validate`, recursive-descent arithmetic, and injection blocking
  - Rich `<vellum-docx-editor-overlay>` (underline, alignment, add/delete paragraph, local undo/redo), split/extended `dxf-adapter.ts` (layers + `LWPOLYLINE`) and `dicom-adapter.ts` (12/16-bit Window/Level LUT + HU readout), and Playwright E2E (`phase29-advanced-extensions.spec.ts`)
- **Phase 30 — Engine Performance: Bundle Slimming, Worker Offloading & Rust WASM GC** (Done)
  - `"sideEffects": false` on `@vellum-sdk/core`/`@vellum-sdk/react`/`@vellum-sdk/vue`, subpath `exports` (`./pdfa`, `./acroform-js`, `./optimizer`, `./signing`, `./compliance`, `./diff`, `./adapters/cad`, `./adapters/dicom`), and `LazyDocumentAdapter` dynamic-import splitting for HWP, DOCX, XLSX, PPTX, Office XML, Email, and TIFF
  - Measured `apps/demo-react` main JS bundle: **559 KB → 481 KB (-78 KB / -14.0%)**, gzip **161.6 KB → 136.1 KB (-25.5 KB / -15.8%)**
  - Worker-offloaded `validateCompliance()`, `optimizeDocument()`, and `convertToPdfA2b()` RPCs with zero-copy `Transferable` `ArrayBuffer` (`pdf-worker-ops.ts`, `worker-client-ops.ts`, `engine-pdf-ops.ts`)
  - Pure-Rust `pdf_gc.rs` (BFS reachability + SHA-256 duplicate stream detection reusing `sha256.rs`) exposed via `vellum_rs_analyze_pdf_gc` FFI and optional Worker bridge (`security-bridge.ts`), verified by `phase30-engine-performance.spec.ts`
- **Phase 38 — Rust WASM Streaming OOXML (`XLSX`/`DOCX`/`PPTX`) Parser** (Done)
  - Zero-DOM byte-slice streaming XML tokenizer (`xml_stream.rs` with depth/entity/size bounds), streaming XLSX (`xlsx_stream.rs`), DOCX (`ooxml_stream.rs`), and PPTX (`pptx_stream.rs`) parsers
  - C ABI FFI exports (`vellum_rs_parse_xlsx_shared_strings_xml`, `vellum_rs_parse_xlsx_sheet_xml`, `vellum_rs_parse_docx_stream_xml`, `vellum_rs_parse_pptx_slide_xml`) in `crates/vellum-wasm/src/office_ffi.rs`
  - Office Worker ↔ `vellum_core.wasm` bridge (`office-wasm-bridge.ts`, `initOfficeWasmOffThread`) with `64 KiB` threshold routing and automatic TS parser fallback
- **Phase 39 — Rust WASM Binary Crypto, Diff & TIFF/DICOM/DXF Decoders** (Done)
  - Pure-Rust RC4-128 & AES-128/256-CBC (`pdf_crypto.rs`), RGBA diff heatmap & Hirschberg linear LCS text diff (`binary_diff.rs`), lazy TIFF IFD & DICOM 16-bit LUT (`tiff_dicom.rs`), and single-pass DXF parser (`dxf_stream.rs`)
  - C ABI FFI exports in `crates/vellum-wasm/src/binary_ffi.rs` and Worker bridge `packages/core/src/worker/binary-wasm-bridge.ts` with `32 KiB` threshold routing and automatic TS fallback
- **Phase 40 — Non-COOP/COEP Default, PDFium Korean Font Fallback & SaaS Options** (Done)
  - `Transferable` Non-COOP/COEP default mode (`requireCrossOriginIsolated?: boolean` opt-in in `EngineOptions`)
  - PDFium Korean font fallback bridge (`packages/core/src/worker/pdfium-fonts.ts`) mounting `fonts.json` entries into Emscripten virtual FS + `_FPDF_AddInstalledFont`
  - `preloadVellum()` deduplicated asset prefetching (`packages/core/src/worker/preload.ts`), SaaS viewer compatibility options (`viewer-saas-options.ts`, `@vellum-sdk/react`, `@vellum-sdk/vue`), and [`docs/MIGRATION.md`](./MIGRATION.md)
- **Phase 41 — Enterprise Security Isolation** (Done)
  - Strict-CSP `pdfium.mjs` ES module wrapper removing `new Function` (`native/build-wasm.sh`, `pdfium-loader.ts`)
  - Document internal resource/SSRF guards (`document-resource-policy.ts`), Rule 9 static XSS lint (`check-boundaries.mjs`), redaction metadata scrubbing & verification (`redaction-verify.ts`), optional `<vellum-sandboxed-viewer>` iframe wrapper (`sandbox-protocol.ts`), and [`docs/SECURITY.md`](./SECURITY.md)
- **Phase 42 — `@rhwp/core` HWP 5.0 / HWPX / HML Editor & Export** (Done)
  - Worker editing RPCs (`hwp-edit-ops.ts`), HWP/HWPX/HML export with password & Content-Loss report (`hwp-export-ops.ts`, guaranteed `DocumentExport.free()`), HWP→PDF conversion, and standalone `<vellum-hwp-editor>` component

### Future Roadmap

- Remote OCSP/CRL network proxy integration and server-backed HSM / qualified timestamp services
- HWP (`@rhwp/core`) font/layout metric refinements ([`docs/HWP_LIMITATIONS.md`](./HWP_LIMITATIONS.md))
