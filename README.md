# Vellum

A multi-framework, high-performance open-source web document viewer SDK powered by **Dual-WASM (prebuilt PDFium WASM + Rust `vellum_core` WASM) inside a Dedicated Web Worker** and a **Lit Shadow DOM Web Component** UI.

## Architecture Overview

- **Core Engine**: Prebuilt PDFium WASM (`pdfium.js` + `pdfium.wasm`, PDFium 162) paired with Rust (`crates/vellum-core`, `crates/vellum-wasm` → `vellum_core.mjs` + `vellum_core.wasm`).
- **Execution Model**: Dedicated Web Worker with Transferable buffers / `SharedArrayBuffer` so heavy PDF rendering, search, annotation serialization, and redaction never block the UI thread.
- **SDK & UI**: Headless TypeScript SDK (`@vellum-sdk/core`), Shadow DOM Web Component (`@vellum-sdk/ui` `<vellum-viewer>`), and generated wrappers for React, Vue, Angular and Svelte. See the [component API](docs/viewer-reference.md) and [migration guide](docs/wrapper-migration.md).

## Key Features (Phases 1–26)

- **Document Rendering & Layouts**: Client-side PDF (Korean/CJK fonts & outlines), **HWP 5.0 / HWPX / HML** (`HwpWasmDocumentAdapter` powered by MIT [`@rhwp/core`](https://github.com/edwardkim/rhwp) inside a dedicated lazy-loaded Web Worker), **Rich DOCX** (`DocxDocumentAdapter`: styles, inline formatting, lists, shaded/merged tables with `vMerge`, multi-column, footnotes/endnotes, floating wrap, basic shapes, images, headers/footers, links, comments, outline, and client **DOCX → PDF** export), **XLSX** (`XlsxDocumentAdapter`: multi-sheet grid, shared strings, merges, formulas, styles), **PPTX** (`PptxDocumentAdapter`: slides, text boxes, tables, embedded images), and Images (`PNG`, `JPG`, `WebP`, `GIF`), virtualized viewport with bounded LRU canvas cache (`12–16` pages), **Continuous / Single / Facing (2-up)** view modes, **Fit Width / Fit Page**, zoom, rotation, dark mode, and drag-and-drop.
- **Annotation Review, Stamps, Watermarks & Collaboration**: Sidebar **Comments** tab (type/status/author filters, threaded replies, `accepted`/`rejected`/`completed` status), preset **stamps** (`APPROVED`/`CONFIDENTIAL`/`DRAFT`/`REVIEWED`), **watermarks**, extended shapes (`arrow`/`cloud`/`polygon`/`callout`), permission model (`current-user`, `read-only`), and `AnnotationCollabBridge` real-time XFDF sync hooks.
- **On-Demand WebFonts (`fonts.json`)**: PDFTron-style manifest (`fontList`, wildcard/regex `matchPatterns`, `fallback`) with lazy fetching via `customFontUrl` / `custom-font-url` and optional `disableBrowserFontSubstitution`. DOCX uses `FontFace` + Canvas font mapping; HWP embeds matched fonts as base64 `@font-face` rules inside rendered SVG before rasterization.
- **URL Loading, Streaming & Password PDF**: Custom `headers`, `credentials`, `AbortSignal`, download progress bar, `HEAD` + HTTP `206` Range chunked loading with automatic streaming `GET` fallback, and accessible `<vellum-password-modal>` for encrypted PDFs.
- **Text Layer, Rust Search Index & PDF Links**: Selectable transparent text overlay, Rust-backed inverted-index search with `wholeWord` and lightweight `regex` options, match highlighting/navigation, and clickable internal page-jump & safe external `http(s)` PDF links.
- **Annotations & Native / Flatten Export**: Highlight, **underline**, **strikethrough**, rectangle, ink, **free text**, sticky note, and signature annotations with Rust-backed Undo/Redo command stack, bidirectional **XFDF** / **JSON** import & export, and non-destructive cloned-doc **Flatten PDF** export.
- **AcroForm Editing**: Interactive HTML overlay for PDF text, checkbox, radio, and select widgets with persistent `saveDocument()` updates.
- **Page Manipulation & Split/Extract**: Rotate, reorder, delete, merge PDFs, and **extract selected pages** (`extractPages([i])`) into standalone PDF binaries.
- **Signatures, Verification & Redaction**: Draw or upload image signatures with XFDF `<stamp><imagedata>` round-trip; Rust **SHA-256 + `/ByteRange` digital signature verification** (`verifySignatures()`), two-stage permanent PDF redaction, **bulk search-match redaction** (`redactSearchMatches`), recursive **Form XObject** sub-object deletion, and Rust **character-level content-stream redaction**.
- **High-Zoom Tiling, Worker Pool, Range Streaming & Split View**: Viewport tile scheduler + bounded `TileLruCache` (`scale >= 2.5`), priority `PdfWorkerPool` with cancellation & single-worker fallback, `RangeChunkReader` (sparse HTTP `206` chunks, `/Linearized` detection, full-GET fallback), and `<vellum-workspace>` multi-tab / side-by-side **Split View** UI.
- **Document Diff, OCG Layers, Embedded Attachments & Measurements**: LCS semantic text diff + RGBA visual pixel heatmap (`<vellum-diff-viewer>`), PDF OCG layer visibility toggles (`<vellum-layer-panel>`), embedded file extraction & download (`<vellum-attachment-panel>`), and distance/perimeter/area drawing measurements with scale calibration & XFDF/JSON export (`<vellum-measurement-layer>`).
- **X.509 Verification, PDF Encryption Save, Multi-Signer Workflow & OCR Plugin**: Zero-dependency Rust ASN.1/DER X.509 certificate parser, CA trust-chain/LTV verification model, PDF 1.7 Standard Security Handler (`V=2`/`R=3`, RC4-128) encryption save in Worker (`encryptPdfBytes`, `<vellum-encryption-dialog>`), sequential/parallel multi-signer workflow with pluggable `Pkcs7SignerHook` (`SignerWorkflowController`, `<vellum-signer-workflow-panel>`), and swappable `OcrProvider` text-layer merge & search (`mergeOcrWithPageText`, `runDocumentOcr`).
- **Cryptographic CMS Verification, PAdES-LTV & PDF 2.0 AES-256 (Phase 22)**: Pure-Rust `wasm32-unknown-unknown`-safe CMS/PKCS#7 `SignedData` `messageDigest` verification and RSA PKCS#1 v1.5 / ECDSA (P-256/P-384) signature verification (`cms_parse.rs`, `cms_verify.rs`), host-injectable `RevocationProvider` (OCSP/CRL) & RFC 3161 `TimestampProvider` with incremental `/DSS` + `/DocTimeStamp` PAdES-LTV appender (`signature-ltv.ts`), PDF 1.7 AES-128 (`V=4/R=4`) & PDF 2.0 AES-256 (`V=5/R=6`, ISO 32000-2 Algorithm 2.B) encryption save (`pdf-sha.ts`, `pdf-aes-crypto.ts`), and updated trust badges / algorithm selector UI (`signature-status.ts`, `encryption-dialog.ts`, `ko`/`en` i18n).
- **Clip-Based Tile Rendering, Progressive Streaming & Integrated Tools Hub (Phase 23)**: Worker-side PDFium clip rendering (`pdfium-tile.ts`, `renderTile` RPC, `TileLruCache(64)` in `PdfWasmDocumentAdapter`), `ProgressivePdfLoader` + PDFium 162 `FX_FILEAVAIL`/`FX_DOWNLOADHINTS` bindings (`progressive-pdf-loader.ts`, `pdfium-avail.ts`), and `<vellum-tools-hub>` integrated directly in `<vellum-viewer>`'s toolbar hosting Layers, Attachments, Measurements, Diff, and Security panels.
- **AcroForm Form Builder, XFA Read-Only & Searchable PDF OCR (Phase 24)**: `FormBuilderController` + incremental `/AcroForm` `/Subtype /Widget` writer (`form-builder.ts`) and Worker `createFormField` RPC (`pdfium-form-builder.ts`), `<vellum-form-builder>` UI with XFA XML read-only fallback parser (`xfa-parser.ts`), and `LazyWasmOcrProvider` (`assetsPath` `.traineddata` lazy loading) + invisible `3 Tr` Searchable PDF exporter (`searchable-pdf.ts`).
- **Content Edit, PDF/A & PDF/UA Compliance & Compact Save Optimizer (Phase 25)**: PDFium text/image object editing & paragraph reflow helpers (`pdfium-content-edit.ts`, `pdfium-image-edit.ts`), `ContentEditHistory` & `<vellum-content-edit-overlay>`, pure-Rust `validate_pdf_compliance` (`compliance.rs`, `vellum_rs_validate_pdf_compliance`, `packages/core/src/compliance.ts`), and `optimizePdfBytes` / `SaveDocumentOptions.optimize` (`pdf-optimizer.ts` with unreachable-object pruning & `/Linearized 1` Fast Web View).
- **Office Charts/OMML, DOCX Inline Editor, TIFF/Email & CAD/DICOM Plugins (Phase 26)**: OOXML chart parser/renderer (`bar`/`line`/`pie`), `m:oMath` OMML math AST, XLSX `cfRule` & PPTX preset shapes (`office-charts-omml.ts`), `<vellum-docx-editor-overlay>` & round-trip OOXML serializer (`docx-serializer.ts`), built-in `TiffDocumentAdapter` (multi-page uncompressed/PackBits) & `EmailDocumentAdapter` (RFC 5322 `.eml` MIME + `.msg` fallback), and lazy-loadable `DxfCadDocumentAdapter` / `DicomDocumentAdapter` reference plugins ([`docs/PLUGIN_ADAPTERS.md`](./docs/PLUGIN_ADAPTERS.md)).
- **Rust WASM Streaming OOXML Parser (Phase 38)**: Zero-DOM byte-slice streaming XML tokenizer (`xml_stream.rs`), streaming XLSX/DOCX/PPTX parsers (`xlsx_stream.rs`, `ooxml_stream.rs`, `pptx_stream.rs`), C ABI FFI exports in `vellum_core.wasm`, and Office Worker bridge (`office-wasm-bridge.ts`) with `64 KiB` threshold routing and automatic TS parser fallback.
- **Rust WASM Binary Crypto, Diff & TIFF/DICOM/DXF Decoders (Phase 39)**: Pure-Rust RC4-128/AES-128/256-CBC (`pdf_crypto.rs`), RGBA pixel diff heatmap & Hirschberg LCS text diff (`binary_diff.rs`), lazy multi-page TIFF & DICOM 16-bit Window/Level LUT (`tiff_dicom.rs`), single-pass DXF parser (`dxf_stream.rs`), and Worker bridge (`binary-wasm-bridge.ts`) with automatic TS fallback.
- **Non-COOP/COEP Default, Korean Font Bridge & SaaS Options (Phase 40)**: Works in `Transferable` mode without COOP/COEP by default (`requireCrossOriginIsolated` opt-in), mounts `fonts.json` Korean fonts via Emscripten FS + `_FPDF_AddInstalledFont` (`pdfium-fonts.ts`), adds `preloadVellum()`, SaaS viewer props across Core/UI/React/Vue, and [`docs/MIGRATION.md`](./docs/MIGRATION.md).
- **Enterprise Security Isolation (Phase 41)**: Strict-CSP `pdfium.mjs` ES module wrapper (zero `new Function` / `'unsafe-eval'`), document resource/SSRF policy & Rule 9 static XSS lint, redaction metadata scrubbing & residual verification, optional separate-origin `<vellum-sandboxed-viewer>` iframe bridge, and [`docs/SECURITY.md`](./docs/SECURITY.md).
- **`@rhwp/core` HWP 5.0 / HWPX / HML Editor & Export (Phase 42)**: Zero-extra-WASM HWP editing RPCs (`hwp-edit-ops.ts`), password-encrypted HWP/HWPX/HML export with guaranteed `DocumentExport.free()` & Content-Loss reporting, HWP→PDF conversion (`hwp-export-ops.ts`), and standalone `<vellum-hwp-editor>` UI component.
- **Print, Accessibility & i18n**: High-DPI print pipeline, keyboard shortcuts (`Ctrl/Cmd+F`, `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`/`Ctrl/Cmd+Y`, `Delete`/`Backspace`, `Escape`), ARIA roles/labels, and `ko`/`en` localization bundles.

### Security Defaults & Recommended Options

- **Signature verification policy & error handling (`#902`, `#987`, `#1277`, `#1636`)**: By default, when no `revocationProvider` is injected, revocation status is displayed as `not_checked` ("폐기 여부 미확인"). Pass `requireRevocationCheck`, `minRsaKeyBits` (default `2048`), and `minEcKeyBits` (default `256`) consistently on `VellumEngine`, `engine.verifySignatures(...)`, `<vellum-viewer>` (`require-revocation-check`, `min-rsa-key-bits`, `min-ec-key-bits`), `@vellum-sdk/react`, and `@vellum-sdk/vue`. Partial options preserve engine-configured `trustedRootFingerprints` unless explicitly overridden (including explicit `[]`). Signatures whose policy compliance cannot be confirmed (unconfirmed revocation when required, weak or missing/invalid key bits, or invalid dates/numbers) are never summarized as verified. Verification failures surface as a distinct `verification_failed` state in Korean and English (separate from no-signature/empty state), and one failing signature does not block displaying sibling signatures.
- **PDF permissions (`#988`)**: Encrypted PDF permission flags (`print`, `copy`, `modify`, `annotate`) and `openedWithOwnerPassword` are exposed via `getDocumentPermissionSummary()`. `EngineOptions.respectPermissions` defaults to `false`; enabling it disables restricted UI actions as an advisory hint (not DRM enforcement).
- **Fuzzing & property tests (`#1017`)**: See [`docs/FUZZING.md`](./docs/FUZZING.md).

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

### Workspace options

Import `@vellum-sdk/ui/workspace` to register both elements. Use the named `VellumWorkspace` component from `@vellum-sdk/react/workspace`, `@vellum-sdk/vue/workspace`, `@vellum-sdk/angular/workspace` or `@vellum-sdk/svelte/workspace` in a framework. Each wrapper exposes `getElement()` through its component ref.

Both panes inherit the workspace's viewer options before opening a tab, including when the secondary pane is recreated. The document size limit applies to each load and the memory budget to each pane. Replace arrays when updating options. After changing workspace properties, await `workspace.updateComplete` before calling a child viewer directly.

```ts
import "@vellum-sdk/ui/workspace";

const workspace = document.createElement("vellum-workspace");
workspace.readOnly = true;
workspace.maxDocumentBytes = 32 * 1024 * 1024;
workspace.disabledElements = ["save", "print"];
workspace.disableContextMenu = true;
workspace.allowedAdapters = ["pdf-wasm"];
workspace.splitMode = true;
document.body.append(workspace);
workspace.addTab("Report", "/sample.pdf");
```

Use `disabledElements` (`disabled-elements` in HTML) to hide toolbar actions. The host still controls file access and authorization.

### External PDF links

Set `allowedLinkDomains` on a viewer or workspace, including the React and Vue wrappers. Use hostnames such as `["example.com", "docs.example.org"]`, or `allowed-link-domains="example.com,docs.example.org"` in HTML. The workspace applies the list to both panes. Replace it to update links on the open document without reloading.

- Omitting the option, passing `[]` or setting an empty attribute leaves the domain filter off. The scheme check still applies.
- A nonempty list limits HTTP and HTTPS links to those hosts and their subdomains, ignoring case. The viewer removes disallowed clickable areas. The underlying PDF text stays visible. Links inside the document and `mailto:` or `tel:` links are unaffected.
- Listen for `vellum-external-link` and call `event.preventDefault()` to cancel an allowed external navigation. The event includes the original URI and zero-based page index. The filter governs the viewer's link controls. The PDF and the original links returned by the SDK remain unchanged.

### Resetting a workspace on account change

Call `await workspace.resetWorkspace()` before changing accounts. A result of `true` means both viewers, all tabs and in-memory restoration data have been replaced with one blank tab. Reacquire viewer references with `workspace.getViewerElement()`. Files and host storage stay intact.

When `workspace.hasUnsavedChanges()` is true, the default reset returns `false`. Ask the user whether to save, discard or cancel. Only change accounts after a successful reset.

```ts
const cleared = await workspace.resetWorkspace({
  async save(changes) {
    // Persist each source and its annotations together. Two panes can share a tab ID.
    await host.saveAll(changes);
    return true;
  },
});
if (cleared) host.switchAccount();
```

The host receives `WorkspaceChange` entries with `tabId`, `title`, `pane` (primary, secondary or inactive), `source` and `annotations`. Keep both pane versions when they diverge. A declined or failed save, a pending edit, or a change during saving leaves the workspace open and returns `false`. Retry after pending work settles. Use `await workspace.resetWorkspace({ discardChanges: true })` only after explicit confirmation. Cancellation requires no call.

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

### Angular and Svelte

Import the named `VellumViewer` from `@vellum-sdk/angular` or `@vellum-sdk/svelte`. Angular uses the standalone selector `ng-vellum-viewer`. Svelte 5 binds a handle with `bind:this`. See [examples for both components](docs/viewer-reference.md).

### Viewer options

Use these properties on `<vellum-viewer>` or pass the same names as wrapper inputs. Supply lists as arrays in JavaScript and comma-separated values in HTML attributes. Replace an array to change it. Set options before assigning `src` or calling `loadDocument()`.

| Property and HTML attribute                             | When it applies       | Behavior when omitted and when set                                                                                                                                                                                                                     |
| ------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `trustedRootFingerprints` · `trusted-root-fingerprints` | Next successful load  | No extra root certificates by default. Supply the trusted root CA SHA-256 fingerprints used for the loaded document's signature checks.                                                                                                                |
| `allowedAssetOrigins` · `allowed-asset-origins`         | Next load             | PDF and HWP runtime assets use the host origin by default. List additional HTTPS origins explicitly. An empty list adds none.                                                                                                                          |
| `allowedAdapters` · `allowed-adapters`                  | Next load             | Omit to keep all registered formats. An empty list allows none. For example, `["pdf-wasm", "email"]` allows PDF and email. Register a custom adapter while its ID is allowed.                                                                          |
| `hideAddressHeaders` · `hide-address-headers`           | Next email load       | Hide From, To, Cc, Bcc and Reply-To in display, page text and search. When off, respect the registered adapter’s default (visible for built-in email). The subject, body and original file may still contain addresses.                                |
| `restrictToOwnAuthor` · `restrict-to-own-author`        | Current viewer update | Off by default. Limit annotation deletion and status changes to `currentUser`. Block mixed-author redactions, undo, redo and XFDF import while restricted. `readOnly` takes priority. The host still handles authentication and authorization on save. |
| `memoryBudgetBytes` · `memory-budget-bytes`             | Current viewer update | The page canvas cache keeps the existing 14-page default. A positive byte limit also evicts least recently used off-screen canvases. The estimate uses pixel width × height × 4. Visible pages can exceed the budget until they leave the viewport.    |

```tsx
<VellumViewer
  allowedAdapters={["pdf-wasm", "email"]}
  currentUser="reviewer"
  restrictToOwnAuthor
  hideAddressHeaders
  memoryBudgetBytes={64 * 1024 * 1024}
/>;
```

### Your own controls (`hideBars`)

Set `hideBars` (`hide-bars` in HTML) to show only the document and draw the controls in your app. The viewer then hides its toolbar, floating controls, annotation bars and panels. Dialogs that protect the document, errors, load progress, screen-reader notices and the actions on a selected annotation stay.

```tsx
const viewer = useRef<VellumViewerHandle>(null);
const [state, setState] = useState<ViewerControlState>();

<button onClick={() => viewer.current?.goToPage((state?.page ?? 1) + 1)}>Next</button>
<button onClick={() => viewer.current?.runCommand({ type: "save" })}>Save</button>
<VellumViewer ref={viewer} hideBars onControlStateChange={(e) => setState(e.detail)} />;
```

- `runCommand(command)` runs `fit`, `view-mode`, `rotate`, `search`, `search-next`, `search-previous`, `annotate`, `tool`, `panel` or `save`. It returns `false` when the document, its permissions, `readOnly` or `disabledElements` do not allow the command. `true` means that the command started: a save can still ask a question or fail with `viewer-error`. Move between pages with `goToPage()` and zoom with `setZoomAnchored()`.
- `getControlState()` returns the page, zoom, search, tool, open panels and what is `available` now. The `control-state-change` event carries the same object each time it changes.
- `panel` opens the viewer's own panel beside the page. Closing it returns the focus to your button.
- Ctrl/Cmd+F is left to your app. Undo, redo, delete and Escape keep working. Apply redaction marks with `applyRedactions()`, which asks no question, so ask first.
- The sheet tabs of a spreadsheet are hidden too. Use `goToPage()` to change the sheet.

Run the React demo with `?own-bar=1` for a complete bar. Its code is in [`apps/demo-react/src/own-bar.tsx`](./apps/demo-react/src/own-bar.tsx).

### Local diagnostic summaries

Subscribe on a single viewer with `viewer.addEventListener("viewer-diagnostic", handleSummary)`, React's `onDiagnostic` or Vue’s `@diagnostic`. The DOM event stays on that viewer. All wrappers receive the original CustomEvent. Its `detail` provides a `VellumDiagnosticSummary` containing just `code`, the SDK's default localized `message` and `locale` (`ko` or `en`). Unrecognized errors use `UNKNOWN`. The existing `viewer-error`, `onError` and `@error` paths expose the original message in `event.detail.message`, which may include document data.

Add `?diagnostics=1` to either demo URL to try two independent viewers. Open an empty file to trigger a summary. The examples keep the latest summary and count in local component state and do not send diagnostics anywhere.

### Headless SDK (`@vellum-sdk/core`)

```ts
import { VellumEngine } from "@vellum-sdk/core";

const engine = new VellumEngine({ assetsPath: "/vellum-assets", locale: "en" });
const doc = await engine.load("/sample.pdf");
const matches = await engine.search("Vellum");
const savedBytes = await engine.saveDocument();
```

### Check a batch of Bates numbers before stamping

```ts
import { findDuplicateBatesNumbers } from "@vellum-sdk/core";

const duplicates = findDuplicateBatesNumbers([
  { pageCount: 3, options: { prefix: "ST-", startNumber: 7, digits: 3 } },
  { pageCount: 2, options: { prefix: "ST-", startNumber: 9, digits: 3 } },
]);
// ST-009 occurs on document 1, page 3 and document 2, page 1.
```

Compare plans before calling `applyHeadersFootersAndBates`. The check uses
the exact formatted labels in `batesLabels`, including padding, prefix and
suffix. It returns `[]` for no duplicates. Each group includes every occurrence
as `{ documentNumber, pageNumber }` in one-based input order. Unnumbered
documents keep their position. A plain header or footer only adds a number
when it contains `{bates}` or a numbering option is set.

Pass a page count from 0 to 10,000 per document. Invalid counts raise
`PAGE_OPERATION_FAILED`. No PDF bytes or filenames are needed. This check
does not reassign numbers, change files, inspect existing printed labels
or account for missing font glyphs.

## Monorepo Packages

| Package / Crate      | Description                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/vellum-core` | Pure Rust domain IR (documents, pages, annotations, HWPX/DOCX), XFDF/JSON, Undo/Redo, inverted-index/regex search, SHA-256 signature verification, content-stream redaction |
| `crates/vellum-wasm` | C ABI FFI staticlib compiled for `wasm32-unknown-emscripten` (`vellum_core.wasm`)                                                                                           |
| `@vellum-sdk/core`       | Headless TS SDK, `DocumentAdapter`, Dedicated Web Worker bridge, `VellumEngine`, i18n & errors                                                                              |
| `@vellum-sdk/ui`         | Lit Shadow DOM `<vellum-viewer>` component, controllers, ARIA & keyboard shortcuts                                                                                          |
| `@vellum-sdk/react`      | Thin React wrapper around `<vellum-viewer>`                                                                                                                                 |
| `@vellum-sdk/angular`    | Standalone Angular 21 and 22 components                                                                                                                                     |
| `@vellum-sdk/svelte`     | Svelte 5 components                                                                                                                                                         |
| `@vellum-sdk/vue`        | Thin Vue 3 wrapper around `<vellum-viewer>`                                                                                                                                 |

## Host Security Headers (`SharedArrayBuffer` — Optional)

Vellum runs in **`Transferable` mode by default** and works on standard **Non-COOP/COEP** hosts. Only if you opt into `SharedArrayBuffer` acceleration (`requireCrossOriginIsolated: true`), serve the page with:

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

# Sync @rhwp/core HWP WASM assets (rhwp.js + rhwp_bg.wasm) into self-hosted wasm/ folders
pnpm sync:rhwp
```

## Documentation

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System architecture, Dual-WASM boundaries, v1 status & post-v1 roadmap
- [docs/BENCHMARKS.md](./docs/BENCHMARKS.md) — 500-page & 20.6 MB PDF performance baseline (`pnpm bench:pdf`)
- [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md) — Development workflow, layer boundaries, mechanical verification & DoD
- [Editing PDF text](./docs/CONTENT_EDITING.md) — Single-line replacement, preview wrapping, and host responsibilities
- [PDF/A and PDF/UA checks](./docs/PDF_COMPLIANCE.md) — Coverage, partial results and sharing check statuses

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) for local setup, architecture boundaries, and the pull request verification workflow, and follow our [Code of Conduct](./CODE_OF_CONDUCT.md).

## License & Third-Party Attribution

- [MIT](./LICENSE)
- HWP 5.0 / HWPX / HML rendering engine: [`@rhwp/core`](https://github.com/edwardkim/rhwp) (MIT License, Copyright Edward Kim). "한글", "한컴", "HWP", "HWPX" are registered trademarks of Hancom Inc.
