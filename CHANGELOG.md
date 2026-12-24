# Changelog

All notable changes to **Vellum** will be documented in this file.

## [Unreleased]

### Added

- **Phase 23 — Clip-Based Tile Rendering, `FX_FILEAVAIL` Progressive Streaming & Integrated Tools Hub**: Added PDFium clip-based `renderTile` pipeline (`pdfium-tile.ts`, `TileLruCache(64)` in `PdfWasmDocumentAdapter`), `ProgressivePdfLoader` and PDFium 162 `FX_FILEAVAIL` / `FX_DOWNLOADHINTS` bindings (`progressive-pdf-loader.ts`, `pdfium-avail.ts`), integrated `<vellum-tools-hub>` toolbar drawer hosting Layers/Attachments/Measurements/Diff/Security panels (`i18n-ko.ts`/`i18n-en.ts` split), updated `docs/BENCHMARKS.md`, and Playwright E2E (`phase23-engine-hub.spec.ts`).
- **Phase 22 — Cryptographic CMS Verification (RSA/ECDSA), OCSP/CRL/TSA LTV Hooks & PDF 2.0 AES-256 Encryption**: Added pure-Rust `wasm32-unknown-unknown`-safe CMS `SignedData` `messageDigest` + RSA/ECDSA (P-256/P-384) verification (`cms_parse.rs`, `cms_verify.rs`, `signature_multi.rs`), host-injectable `RevocationProvider` (OCSP/CRL) and RFC 3161 `TimestampProvider` with incremental `/DSS` + `/DocTimeStamp` appender (`signature-ltv.ts`), pure-TS PDF 1.7 AES-128 (`V=4/R=4`) and PDF 2.0 AES-256 (`V=5/R=6`, ISO 32000-2 Algorithm 2.B) encryption (`pdf-sha.ts`, `pdf-aes-crypto.ts`, verified with real PDFium WASM decryption), cryptographic trust badges & algorithm selector UI (`signature-status.ts`, `encryption-dialog.ts`, `ko`/`en` i18n), and Playwright E2E (`phase22-crypto-aes.spec.ts`).
- **Phase 21 — X.509 Chain Verification, PDF Encryption Save, Multi-Signer Workflow & OCR Plugin**: Added zero-dependency Rust ASN.1/DER X.509 certificate parser & CA chain/LTV model (`x509.rs`), PDF 1.7 RC4-128 encryption save (`pdf-crypto.ts`, `pdf-encryption.ts`, Worker `saveDocument({ encryption })`, `<vellum-encryption-dialog>`), multi-signer sequential/parallel workflow & pluggable `Pkcs7SignerHook` (`signer-workflow.ts`, `<vellum-signer-workflow-panel>`), swappable `OcrProvider` text-layer merge (`ocr.ts`), and Playwright E2E (`phase21-security-ocr.spec.ts`).
- **Phase 20 — PDF Diff, OCG Layers, Embedded Attachments & Drawing Measurements**: Added semantic/visual diff engine (`document-diff.ts` + `<vellum-diff-viewer>`), PDF OCG layer extractor/controller (`pdf-layers.ts` + `<vellum-layer-panel>`), PDF `/EmbeddedFiles` extractor & download panel (`pdf-attachments.ts` + `<vellum-attachment-panel>`), drawing measurement geometry/XFDF/JSON engine (`measurement.ts` + `<vellum-measurement-layer>`), `docs/CONTENT_EDIT_FEASIBILITY.md`, and Playwright E2E (`phase20-tools.spec.ts`).
- **Phase 19 — High-Zoom Tile Scheduler, Worker Pool, Range Streaming & Split View Workspace**: Added `tile-scheduler.ts` (`computeVisibleTiles`, `TileLruCache`), `worker/worker-pool.ts` (`PdfWorkerPool` with priority queue, `AbortSignal`/tag cancellation, single-worker fallback), `range-chunk-reader.ts` (`RangeChunkReader` with `/Linearized` detection, sparse HTTP `206` LRU & GET fallback), `<vellum-workspace>` multi-tab & Split View component, updated `docs/BENCHMARKS.md`, and Playwright E2E (`workspace-split.spec.ts`).
- **Phase 18 — XLSX / PPTX Office Adapters & DOCX Advanced Layout**: Added zero-dependency `XlsxDocumentAdapter` (multi-sheet grid, shared strings, merges, formulas, styles), `PptxDocumentAdapter` (slides, text boxes, tables, media), `default-adapters.ts`, DOCX `vMerge` / multi-column / footnotes / floating wrap / basic shapes, client-side DOCX→PDF 1.4 export (`docx-pdf-export.ts`), and Playwright E2E (`office-suite.spec.ts`).
- **Phase 17 — Annotation Review Panel, Stamps/Watermarks & Collaboration Hooks**: Extended Rust IR/XFDF (`AnnotationStatus`, `in_reply_to`, `Stamp`, `Watermark`, `Arrow`, `Cloud`, `Polygon`, `Callout`), rebuilt `vellum_core.wasm`, added sidebar **Comments** panel with type/status/author filters and threaded replies, preset stamp & watermark UI, `AnnotationCollabBridge` / permission model (`current-user`, `read-only`), and Playwright E2E (`annotation-review.spec.ts`).
- **Phase 16 — PDFTron-style `fonts.json` Manifest & On-Demand WebFont Loader**: Added `font-manifest.ts` (`parseFontManifest`, `exact`/`wildcard`/`regex` matching, `DEFAULT_KOREAN_FONT_PATTERNS`) and `font-loader.ts` (`WebFontLoader` lazy fetching/caching, SVG base64 `@font-face` injection), `EngineOptions` (`customFontUrl`, `disableBrowserFontSubstitution`), `<vellum-viewer>` attributes, DOCX/HWP adapter integration, and Playwright E2E (`custom-fonts.spec.ts`).
- **Phase 15 — PDFTron-grade Rich DOCX Engine**: Modular OOXML parser/layout/renderer (`packages/core/src/adapters/docx/`), `DocxDocumentAdapter` registered ahead of `OfficeDocumentAdapter` (styles, bold/italic/underline/strike/color/highlight, lists, shaded/merged tables, embedded images, headers/footers, hyperlinks, Word comments as sticky notes, outline navigation, dynamic CJK/Latin wrapping & pagination), `rich-korean-sample.docx`, and Playwright E2E (`docx-viewer.spec.ts`).

### Performance

- **Issue #105 — 500p Far-Page Jump Optimization**: Snapped far jumps (`behavior: "auto"`), virtualized sidebar thumbnails with `IntersectionObserver`, and added `renderPageNow()` in `goToPage()` — Chromium 500p jump avg dropped `1317 ms → 10 ms` (131× faster) and WebKit `258 ms → 29 ms` (8.9× faster).

## [0.2.0] - 2026-12-24

Major feature release adding Rust-backed inverted-index/regex search, HWPX/DOCX/HWP 5.0 support (`@rhwp/core`), digital signature verification, content-stream precision redaction, search/signature UI exposure, and large-PDF performance benchmarks.

### Added

- **Phase 10 — Rust Inverted-Index & Regex Search Engine**: Added `mini_regex.rs`, `search_index.rs`, `search_ffi.rs` (`_vellum_rs_index_*`), `search-index-bridge.ts`, and `wholeWord`/`regex` options in `SearchOptions`; extracted `pdfium-outline.ts`.
- **Phase 11 — Rust HWPX/DOCX Parser & `OfficeDocumentAdapter`**: Added zero-dependency `office.rs` + `office_ffi.rs` (`_vellum_rs_parse_office_xml`), minimal ZIP reader (`office-zip.ts`, Stored/Deflate), and `OfficeDocumentAdapter` registered in `VellumEngine`.
- **Phase 12 — Rust PDF Signature Verification & Content-Stream Redaction**: Added zero-dependency FIPS 180-4 `sha256.rs`, `/ByteRange` + `/Contents` PKCS#7 structural verifier (`signature_verify.rs`), character-level `BT ... ET` literal-string redactor (`content_stream.rs`), `security_ffi.rs`, `security-bridge.ts`, and `VellumEngine.verifySignatures()` Worker RPC.
- **Phase 13 — Dedicated Worker HWP 5.0 / HWPX / HML Engine (`@rhwp/core`, MIT)**: Added `pnpm sync:rhwp` (`scripts/sync-rhwp-assets.mjs`), `rhwp.js`/`rhwp_bg.wasm` boundary isolation (Rules 3 & 5), lazy-loaded HWP Worker runtime/client (`hwp-protocol.ts`, `hwp-runtime.ts`, `hwp-worker.ts`, `hwp-worker-client.ts`), `HwpWasmDocumentAdapter` (SVG→`<canvas>`, text layer, search, password detection), toolbar `accept` support, HWP 5.0 fixture, and Playwright E2E (`hwp-viewer.spec.ts`).
- **Phase 14 — Search Options & Signature Verification UI**: Added `Whole Word` / `Regex` accessible search bar toggles (`aria-pressed`, `ko`/`en` i18n), toolbar digital signature status badge (`Signature Valid` / `Modified After Signing`), expandable SHA-256 digest details panel (`signature-status.ts`), and Playwright E2E (`search-options-and-signature.spec.ts`).
- **Performance Benchmarks (`#87`)**: Added `scripts/run-perf-benchmark.mjs` (`pnpm bench:pdf`) and `docs/BENCHMARKS.md` baseline (500p text PDF: `140–177 ms` TTFP, `4–8 ms` Rust search, `14` active LRU canvases; 20.6 MB image PDF: `99–129 ms` HTTP `206` Range TTFP).

## [0.1.0] - 2026-12-24

Initial public release covering Phases 1–9 of the Dual-WASM Dedicated Web Worker document viewer SDK.

### Added

- **Dual-WASM Engine (`@vellum/core`, `crates/vellum-core`, `crates/vellum-wasm`)**: Prebuilt PDFium WASM + Rust `vellum_core` WASM running inside a Dedicated Web Worker with Transferable buffers / optional `SharedArrayBuffer`.
- **Rendering & Layout (`@vellum/ui`, `@vellum/react`, `@vellum/vue`)**: Virtualized viewport with bounded LRU canvas cache (`<= 14` pages), Korean/CJK PDF rendering, images (`PNG`/`JPG`/`WebP`/`GIF`), Continuous / Single / Facing (2-up) view modes, Fit Width / Fit Page, zoom, rotation, outline, thumbnails, dark mode, drag-and-drop.
- **URL Loading & Security**: Custom `headers`, `credentials`, `AbortSignal`, download progress bar, `HEAD` + HTTP `206` Range chunked download with automatic streaming `GET` fallback, and `<vellum-password-modal>` for encrypted PDFs (`_FPDF_GetLastError() === 4`).
- **Text Layer, Search & Links**: Selectable transparent text overlay, cross-page Korean/English keyword search with match navigation & highlighting, and clickable internal page-jump & safe external `http(s)` PDF links.
- **Annotations & Serialization**: Highlight, underline, strikethrough, rectangle, ink, free text, sticky note, and signature annotations with Rust-backed Undo/Redo command stack, bidirectional XFDF/JSON import & export, and non-destructive cloned-doc Flatten PDF export.
- **AcroForm Editing**: Interactive HTML overlay for PDF text, checkbox, radio, and select widgets with persistent `saveDocument()` updates.
- **Page Manipulation & Split/Extract**: Rotate, reorder, delete, merge PDFs, and extract selected pages (`extractPages`) into standalone PDF binaries.
- **Signatures & Redaction**: Draw/upload image signature modal with XFDF `<stamp><imagedata>` round-trip; two-stage permanent PDF redaction, bulk search-match redaction (`redactSearchMatches`), and recursive Form XObject child object deletion.
- **Print, Accessibility, i18n & Quality**: High-DPI print pipeline, Shadow DOM-safe keyboard shortcuts, ARIA roles/labels, structured `VellumError` codes, `ko`/`en` localization bundles, `pnpm verify` mechanical checks, and 20 cross-browser Playwright E2E tests (`chromium`/`webkit`) including a 120-page LRU cache stress test.
