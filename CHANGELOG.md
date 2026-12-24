# Changelog

All notable changes to **Vellum** will be documented in this file.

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
