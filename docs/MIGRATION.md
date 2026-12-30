# Migrating to Vellum from Commercial PDF Viewers

For existing Vellum apps, see the [breaking wrapper API changes](wrapper-migration.md).

This guide maps common commercial web PDF viewer options (e.g. Nutrient / PSPDFKit / Apryse WebViewer) to Vellum's open-source SDK (`@vellum-sdk/core`, `@vellum-sdk/ui`, `@vellum-sdk/react`, `@vellum-sdk/vue`).

## 1. Non-COOP/COEP Default Mode (`#1036`)

Vellum executes PDFium and Rust WASM inside a Dedicated Web Worker using `Transferable` `ArrayBuffer` messages by default. Host apps **no longer need** `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy` headers for PDF rendering, search, redaction, or saving.

- Set `requireCrossOriginIsolated: true` in `EngineOptions` only if your deployment explicitly wants to enforce COOP/COEP for optional `SharedArrayBuffer` acceleration.

## 2. Option Mapping Table

| Commercial Viewer Concept             | Vellum Option / API                               | Notes                                                                                                           |
| ------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Background asset preload              | `preloadVellum({ assetsPath })`                   | Shares requests and retries missing files on the next call for the same base URL.                               |
| Korean font fallback                  | `customFontUrl` + `fonts.json`                    | [Configure PDF font substitution](#korean-fonts-in-pdfs) before opening a document.                             |
| Disable interactive forms             | `disableForms` / `disable-forms`                  | Hides the form layer and removes its controls from keyboard navigation. Ignores changes from inactive controls. |
| Disable text selection                | `disableTextSelection` / `disable-text-selection` | Disables selection in the page text layer. Search and SDK text extraction remain available.                     |
| Keep annotation/redaction tool active | `keepSelectedTool` / `keep-selected-tool`         | Defaults to false. A completed placement returns to Select. Set to true for repeated placements.                |
| Redaction fill / outline color        | `redactionFillColor` / `redactionOutlineColor`    | Styles pending marks with a dashed outline and translucent fill (28% during a drag and 22% after placement).    |
| Disable right-click save menu         | `disableContextMenu` / `disable-context-menu`     | Blocks browser `contextmenu` events inside `<vellum-viewer>`                                                    |

These are viewer controls. A visible redaction mark still has underlying content until you apply redactions. The preview colors do not change the applied PDF. In HTML use `redaction-fill-color` and `redaction-outline-color`.

### Background asset preload

Call `preloadVellum({ assetsPath })` before mounting a viewer, and call it again after
connectivity returns. The SDK checks the allowed origins on every call. Paths resolving
to the same WASM directory share one batch. Different directories have independent results.

- `prefetchedFiles` lists all successful files for that base in the order
  `pdfium.mjs`, `pdfium.wasm`, `vellum_core.mjs`, `vellum_core.wasm`.
- `cached` is true when joining a running batch or reusing a complete result.
  The call that starts a batch returns false, including a retry. If one file failed,
  the next call requests just that file. If all failed, the next call requests all four.
- `resetPreloadVellumCache()` clears SDK records for all paths. The next call starts a fresh
  batch. Earlier requests still resolve for their callers and cannot update the new records.
  The browser HTTP cache remains intact, so a fresh SDK request may reuse a cached response.

### Korean fonts in PDFs

For PDFs with unembedded Korean fonts, set `customFontUrl` before loading the
document. Start with a mounted `<vellum-viewer>` without a `src` attribute.

```ts
import "@vellum-sdk/ui/viewer";

const viewer = document.querySelector("vellum-viewer")!;
viewer.customFontUrl = "/pdf-fonts";
await viewer.loadDocument("/sample.pdf");
```

Serve `/pdf-fonts/fonts.json` and a Korean font you have permission to distribute
from the same origin. Use a single-face TTF or OTF file. This example maps
`HYSMyeongJo*` to the supplied face and uses it for other unmatched Korean requests.

```json
{
  "fontList": [{ "id": "korean", "family": "Example Korean", "file": "korean.ttf" }],
  "matchPatterns": [{ "match": "HYSMyeongJo*", "type": "wildcard", "target": "korean" }],
  "fallback": "korean"
}
```

If `fallback` is omitted, the Worker can use the first recognized Korean family
(such as `AppleGothic` or `Noto Sans KR`) for unmatched Korean requests.
For Korean requests, a candidate must map at least one Hangul syllable in
Unicode cmap format 4 or 12. A subset may still lack individual characters.
The PDF Worker preloads eligible fonts from the first 256 manifest entries.
It accepts up to 20 MiB per file and caches up to 64 MiB. After 10 seconds it
cancels pending font requests and uses the files already loaded. The faces live in
that Worker. Browser CSS and `FontFace` registration serve other rendering paths.
Reopen the PDF after changing the font directory or fixing a missing file.

If substitution fails, some text may appear blank. The warning banner and
`DocumentInfo.warnings` report up to 32 distinct missing Korean font names
encountered since opening the PDF, as of the last document information update.
Check later pages separately when using progressive loading. Reopen a saved PDF
to refresh the list after deleting pages.

### Checking custom font files before registration

For a controlled deployment, calculate SHA-256 on each approved file, for
example with `shasum -a 256 korean.ttf`. Keep those 64 hexadecimal digits in
the host application's reviewed release configuration. Key them by the exact
case-sensitive `id` in `fonts.json`. Include separate IDs for every weight,
style and fallback you want to allow. The SDK ignores hashes supplied by the
downloaded manifest.

```ts
import "@vellum-sdk/ui/viewer";
import { approvedKoreanSha256 } from "./release-config.js";

const viewer = document.querySelector("vellum-viewer")!;
viewer.customFontUrl = "/fonts/2026-12";
viewer.fontIntegrity = { korean: approvedKoreanSha256 };
await viewer.loadDocument("/sample.pdf");
```

Pass the same options to `VellumEngine`, or pass `fontIntegrity` to
`new WebFontLoader({ fontIntegrity })`. The viewer accepts a JavaScript property.
Omit the map to keep the previous behavior. An empty map allows no custom files.
A supplied map requires a matching digest for each selected file. The check
runs on cached bytes too. It uses [Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest)
and skips files when verification is unavailable, including in insecure contexts.

The PDF Worker and the DOCX, XLSX, PPTX and HWP adapters skip rejected bytes.
Check `DocumentInfo.warnings` or the viewer's warning banner to see whether a
verified substitute was selected. Otherwise expect a generic browser font
or missing text. HWP can report a warning on its first render. Verified web
fonts use distinct CSS names. Use the returned `familyMap` for custom rendering.
Existing host and browser registrations remain under their original names.

When replacing a font, review the new bytes, update the digest and publish the
manifest and files under a new versioned directory. Switch the map and URL
together before reopening the document. A change to the map alone rechecks
the existing cache and can reject the old file. It does not refresh the
manifest, force an HTTP download or alter an already open document.

### Releasing browser fonts and refreshing the SDK cache

A document keeps its SDK-installed web fonts while it is open. Two viewers
can share one registration in the same browser document when the family,
weight, style and bytes match. Closing one keeps the other usable. A failed
replacement preserves the displayed document's fonts. Use `viewer.clearDocument()`
when closing a document permanently. Removing the last user removes only the
SDK's own `FontFace` objects. Host-installed faces with the same name are kept.

Direct users of `WebFontLoader` can release one result at a time. Use the
returned family names while the result is held.

```ts
import { WebFontLoader } from "@vellum-sdk/core";

const fonts = new WebFontLoader();
const first = await fonts.loadFontsForDocument(["Example Korean"], "/pdf-fonts");
const second = await fonts.loadFontsForDocument(["Example Korean"], "/pdf-fonts");
first.release?.(); // The second result still holds its faces.
second.release?.(); // A later load can reuse the cached bytes.
fonts.reset(); // Drop this loader's manifest and file caches.
```

`reset()` also releases the loader's remaining direct results and invalidates
unfinished loads. Late downloads and browser font parsing cannot register a
released face or refill cleared caches. A superseded direct load returns empty
mappings and assets. An interrupted viewer using font checksums gets a generic
font and a warning instead of a previously registered family. Calling `reset()` or a result's `release()` repeatedly is safe.

Use `defaultWebFontLoader.reset()` for the shared DOCX, XLSX, PPTX and HWP
loader. Faces held by open documents or other loaders remain registered.
Close documents before switching a shared configuration, then reopen them.
The browser's HTTP cache is separate. Use a versioned URL for changed files.
PDFium's custom faces live inside the PDF Worker and end with that Worker.

### Shared Office Worker lifetime

Call `setOfficeWorkerIdleTimeout(30_000)` from `@vellum-sdk/core` to release the shared
Office Worker after 30 seconds without work. This setting applies to all viewers using
the same SDK module. The default is `0`, which keeps the Worker ready. Use an integer
from 1 to 2,147,483,647 milliseconds. Other values disable idle shutdown.

The interval starts after the final outstanding task finishes, including WASM
initialization, Office parsing, layout and image comparisons. New work cancels
the timer. Changing the interval while idle restarts it from that moment. The next
Office load after shutdown creates a Worker and initializes the configured assets
again. Open documents remain usable. This option has no effect on the SDK's JavaScript
fallback on WebKit or the dedicated PDF and HWP Workers.

### Office processing and recovery

The shared Worker accepts one document or visual comparison at a time. Its 15-second
task deadline starts at dispatch. Waiting in the queue does not count toward this
deadline. Optional WASM initialization can run alongside parsing.

If the Worker stops during processing, the active request fails with
`OFFICE_WORKER_FAILED`. A task that exceeds its deadline fails with
`OFFICE_WORKER_TIMEOUT`. In both cases a fresh Worker handles queued requests.
The SDK never retries the failed task on the main thread. A normal document error
keeps the Worker available for the next request.

If the module cannot start within 15 seconds or the browser uses the built-in
JavaScript fallback, Office parsing is limited to a 16 MiB input, 4,096 ZIP entries,
32 MiB of declared uncompressed data and 32 MiB of cumulative reads. The fallback
for asynchronous visual comparison accepts up to 4,194,304 pixels. Exceeding a
limit raises `OFFICE_FALLBACK_LIMIT`. These limits apply to SDK tasks that would
otherwise run on the Office Worker.

### HWP deadlines and reopening a document

The HWP Worker has 45 seconds to initialize, 30 seconds per document request
and one second to close. The deadline starts when the SDK sends a request.
On timeout the SDK terminates the Worker and rejects its pending requests with
`HWP_INIT_TIMEOUT` or `HWP_REQUEST_TIMEOUT`. The error details include the
operation and its deadline in milliseconds.

If processing stops, show the localized error and let the user reopen the original
file. Later operations on an interrupted document return `HWP_REOPEN_REQUIRED`.
Unsaved edits may be lost. Check the last saved copy before making new edits.
The SDK cannot confirm the result of an interrupted edit or export and does not
replay it. Opening the document again creates a fresh Worker.

The HWP renderer supports up to 10,000 pages. An invalid or excessive page count
raises `HWP_PAGE_LIMIT`. A rejected replacement preserves the previous document.
If an in-place edit exceeds the limit, the modified handle is closed and the user
must reopen the original file.

### Regular expression search

PDF and Office searches with `regex: true` accept up to 256 Unicode code points and 12 nested groups. Each search shares a two-second deadline and a budget of 200,000 match attempts across all pages, including empty matches and PDF line-break handling. JavaScript engines do not expose their internal backtracking count. A separate Worker lets the caller stop a slow match without closing the document. Synchronous page extraction and geometry work check the deadline at processing boundaries.

Handle `REGEX_LIMIT_EXCEEDED` by simplifying the pattern and retrying. Invalid syntax still raises `INVALID_REGEX`. A failed search returns no partial results, and `redactSearchMatches` does not modify the document. Hosts must serve the bundled module Worker and allow it under their worker policy. Node hosts need `node:worker_threads` via `process.getBuiltinModule`.

### PDF permissions and confirmations

Set `respectPermissions` in React or Vue, or add the `respect-permissions` attribute to a viewer or workspace. The default is `false`. When enabled, the viewer uses the PDF permission metadata reported by the Worker.

| PDF permission | Controls when restricted                                                |
| -------------- | ----------------------------------------------------------------------- |
| Print          | Disables Print                                                          |
| Copy           | Disables page text selection, page extraction and XFDF export           |
| Modify         | Disables page edits, merge, flatten, form entry and permanent redaction |
| Annotate       | Disables annotation editing and redaction                               |

These restrictions are advisory. Enforce authorization on your server. The UI allows operations when permission metadata is unavailable or the document was opened as an owner. The standard PDF loader reads the metadata from the original bytes. A custom adapter or a streaming session without the full file may omit it. Explicit host restrictions such as `readOnly` and `disableTextSelection` remain in effect.

`engine.saveDocument({ flatten: true })` now includes annotations added in Vellum. Use `{ flatten: true, includeAnnotations: false }` to flatten only annotations in the original PDF. Without flattening, SDK annotations still require `includeAnnotations: true`. Flattening skips pending redaction marks and does not remove the underlying content.

With unapplied redaction marks, the viewer emits a cancelable `vellum-pending-redactions` event before a regular or encrypted save, flatten, extract, print or XFDF export. Its detail contains `count` and `action`. Call `event.preventDefault()` to stop the operation and handle the warning in your host. Otherwise the user can cancel, continue with the original content intact, or permanently apply the marks first when permitted. Programmatic SDK saves and workspace snapshots keep their existing behavior.

Avoid editing the document while redactions are being applied. A concurrent edit can stop export after the Worker has already removed content. In that case, review the document and any remaining marks before trying again.

The Tools Hub asks for confirmation before downloading attachments. The standalone attachment panel retains its original direct download behavior. In either case a host can cancel the `attachment-download` event. Servers must check download authorization independently.

The DOCX review bar asks for confirmation before accepting or rejecting all pending changes. When reusing the bar and the same change list across documents, change its `documentId` property to invalidate any outstanding decision.

### Keyboard access to encrypted save

Opening `<vellum-encryption-dialog>` focuses the user password field. Tab and Shift+Tab cycle through the form. Escape and Cancel clear the inputs, set `open` to `false` and emit `vellum-encrypt-cancel` without submitting. Reopen it from the Security tab or set `open` to `true` on a standalone dialog.

The Tools Hub restores focus to the button that opened the form. Standalone hosts can set the `returnFocus` property to an `HTMLElement` when the opener does not receive focus automatically. A valid submission clears the inputs and emits one `vellum-encrypt-save` event. Keep its detail out of application logs.

### Password event listeners

Listen directly on the component that collects the value. The viewer handles
`password-submit` inside its shadow root and Tools Hub handles
`vellum-encrypt-save` on its dialog. Neither event reaches the host page
through the viewer. Use `vellum-pdf-save` to observe a completed save.

For standalone `<vellum-password-modal>`, `<vellum-encryption-dialog>` and
`<vellum-hwp-editor>`, move delegated listeners for `password-submit`,
`vellum-encrypt-save` and `hwp-export` to the component itself. These events
neither bubble nor cross a shadow boundary. A capture listener on a light DOM
ancestor can observe the event type with a null detail. Read `event.detail`
in the direct listener **before** any `await`. After dispatch, the event
returns null. Avoid retaining or logging the values. This limits routine event
propagation. Scripts with access to the component can still install a direct
listener. See [HWP export](HWP_LIMITATIONS.md) for the host integration.

## 3. React & Vue Example

```tsx
import { preloadVellum } from "@vellum-sdk/core";
import { VellumViewer } from "@vellum-sdk/react";

preloadVellum({ assetsPath: "/vellum-assets" });

export function Viewer() {
  return (
    <VellumViewer
      src="/sample.pdf"
      assetsPath="/vellum-assets"
      disableContextMenu
      keepSelectedTool
      redactionFillColor="#000000"
      redactionOutlineColor="#ef4444"
    />
  );
}
```

### PDF attachment discovery

`listPdfAttachments` and `extractPdfAttachments` now follow the PDF catalog's embedded file name tree, file attachment annotations on its pages, and associated files on the catalog, pages, annotations, structure elements and XObjects. A file specification referenced by several of these paths is returned once. Older files that only contain disconnected file specifications or lack a catalog must register their attachments to appear in the list.

An embedded PDF is one attachment. To list its own attachments, extract its bytes and pass them to `listPdfAttachments` separately. Set limits for each extraction and check `skippedReason` before using the returned bytes.

Treat attachment IDs as opaque keys within a document revision. Separate file specifications sharing a stream now have distinct IDs, even with identical names. Unshared streams keep their existing IDs. Match list and extraction results by ID on the same PDF bytes and refresh the list after editing the document.

### Classic PDF edits

Editing outlines, page labels, links, barcodes or Bates stamps checks the source and the new revision. Each may contain up to 1,024 classic trailer dictionaries of up to 1 MiB each. An incremental edit adds one dictionary, so an input already at 1,024 cannot accept another revision. Catch `PDF_TRAILER_LIMIT_EXCEEDED` to keep the original open and display the localized error. Attached PDFs are separate documents and do not count toward the outer limits.

### PDF rewrites and sparse object numbers

Full rewrites group consecutive object numbers into classic cross-reference subsections. Read each subsection's first number and count. The trailer's `/Size` can be larger than the number of entries. Object zero remains the free entry. Vellum accepts in-use numbers from 1 to 25,165,824, following [PDFium's object number limit](https://pdfium.googlesource.com/pdfium/+/refs/heads/main/core/fpdfapi/parser/cpdf_parser.h). A rewrite that requires a higher number for a new object also raises `PDF_OBJECT_NUMBER_OUT_OF_RANGE`. Keep the original bytes when a rewrite fails.

### Object streams and XFA packets

Each SDK read can expand up to 256 PDF object streams, 16 MiB and 8,192 declared objects per stream, and 64 MiB and 65,536 declared objects in total. Raw and Flate streams share the same limits. Object counts include repeated object numbers.

XFA reads check up to 256 packet references including repeats. `extractAllXfaXmlFromPdf` joins each referenced packet once, in first-reference order. The 32 MiB allowance applies to the total bytes read before UTF-8 decoding. Reading just the primary packet counts its bytes alone. XFA updates check all packets both before and after replacing the datasets XML.

Catch `PDF_DATA_LIMIT_EXCEEDED` to report the localized error. The SDK stops the operation at the limit and returns no partial list or XML. Keep the input bytes for retry or use a smaller document.

### PDF metadata during viewing

The viewer reads layers and attachments together in a separate module Worker. Allow the generated `pdf-metadata-worker.js` entry (including any build hash) in the host's Trusted Types policy. See [CSP setup](CSP.md). The viewer no longer requests the two logical module URLs for automatic layer and attachment extraction.

The first page and zoom controls can be ready before either list is populated. Replacing or closing the document cancels a pending read. The viewer reports processing limits via `viewer-error` with `PDF_DATA_LIMIT_EXCEEDED`. A failed metadata read or 15-second Worker timeout reports `PDF_METADATA_FAILED` without closing the PDF. The synchronous layer and standalone attachment APIs remain available.

Each object stream's offset table is limited to 256 KiB. Offsets must start at zero, increase strictly, and stay inside the object body. Across all streams the parser accepts up to 48 MiB of object bodies per read, including superseded entries. This is separate from the combined 64 MiB limit on decoded headers and bodies.

### Incremental PDF layers and attachments

For PDFs with cross-reference streams, the SDK follows the active revision and inherits unchanged entries through `/Prev`. A normal row selects an offset and generation. A compressed row selects an object stream and an index in that stream. A free row removes the old entry. This also applies when classic tables and streams alternate or a table has a supplementary `/XRefStm`.

The metadata reader accepts raw and Flate cross-reference streams, including 8-bit PNG predictors. It limits a read to 1,024 sections, 1 MiB per dictionary and 1,048,576 rows. Cross-reference stream data shares the 64 MiB object stream allowance. When an identified cross-reference stream cannot be decoded, direct reads report `PAGE_OPERATION_FAILED` and automatic viewing reports `PDF_METADATA_FAILED`. Table-only files and fragments without a stream index retain their previous extraction behavior.

### On-demand attachment downloads

The viewer lists stored sizes and requests a file only when the user selects its download button. Listen for the cancelable `attachment-download` event to access the extracted bytes. This can happen asynchronously after the click. The Tools Hub still asks for confirmation before saving to disk. The standalone panel still accepts preloaded `PdfAttachment[]`.

For headless use, `openPdfMetadataInWorker(source, { signal })` returns rows with a `read()` function for available files. Check for `skippedReason` before use. Abort the signal on replacement or close to release cached data and cancel pending reads. Each request has 15 seconds. If communication stops, reopen the document. Explicit bulk extraction with `extractPdfAttachments` and `readPdfMetadataInWorker` remains available. Unsupported filters return the stored bytes with `compressed: true`.

A list can contain up to 256 attachments. Direct calls throw `PDF_ATTACHMENT_LIMIT_EXCEEDED` above this count. The viewer reports the limit in the panel while retaining layers. Default limits are 50 MiB per file and 150 MiB per read session. Each unique stream is processed once and a failed attempt consumes its remaining per-file allowance. Each distinct attachment ID counts separately towards total returned bytes even when IDs share a stream. Reading the same ID again returns an independent copy without a second charge.

### Repeated and oversized PDF layer lists

The SDK returns each active layer once, in order of first reference. It accepts up to 256 distinct layers. Duplicated references do not count toward that limit. If the limit is exceeded, `extractPdfLayers(bytes, { onWarning })` calls the optional handler once with `{ code: "PDF_LAYER_LIMIT_EXCEEDED", limit: 256 }` and returns an empty array. The two Worker metadata APIs set `pdfLayerLimitExceeded: true` in this case.

The viewer keeps the document's visibility settings, continues to display attachments and replaces layer controls with a warning. A partial list would make it possible for a bulk change to alter hidden layers the user cannot see.

### PDF structure depth (#1332)

Page editing, form coordinates, searchable PDF output, attachment trees and transparency or color conversion accept up to 64 levels per traversal. Count the first node and the leaf. For example, a page tree with a root `/Pages` and one direct child `/Page` has depth two. The parent chain used for inherited geometry has the same limit in reverse. An indirect array holding the children does not add a page level. Repeated references within a traversal are skipped.

Handle `PDF_STRUCTURE_LIMIT_EXCEEDED` on direct calls or the viewer's `viewer-error` event when listing attachments. The SDK stops the affected operation, preserves the original bytes and returns no partial output. Use a document with fewer nested levels to retry.

### PDF fallback font mappings (#1323)

When embedding an Identity-H fallback font, `embedUnembeddedFonts` and `convertToPdfA2b` with `embedFontBytes` accept source codes from 0 to 65,535. Existing embedded descendant fonts retain their font programs. The SDK maps individual UTF-16BE scalars in `/ToUnicode` to TrueType glyphs. It preserves the original text mapping and does not shape multi-character sequences.

Each call accepts 65,536 `bfrange` rows and 1,048,576 total entries after expanding ranges and counting individual `bfchar` entries. This counts repeated rows and rereads of shared streams across fonts. Decoded mapping streams are limited to 16 MiB each and 64 MiB in total. If a limit is exceeded the SDK throws `PDF_FONT_MAPPING_LIMIT_EXCEEDED` with `details.kind` (`cid`, `ranges`, `entries` or `bytes`) and `details.limit`. Keep the original bytes and retry with a document within the supported range. No partial file is returned.

### Rewriting PDF object streams (#1149)

Both optimizers, PDF/A conversions, color conversion and transparency flattening resolve the active cross-reference entries before writing ordinary objects. The result can be larger than the compressed original. PDF/UA tagging and font embedding append updates and keep the original revision. Unsupported stream filters, incomplete indexes or an unresolved catalog stop the operation with `PAGE_OPERATION_FAILED`. Existing size and object number limits still apply.

XFA field conversion requires ordinary objects. A document with no readable XFA fields keeps its original bytes and returns a warning. When fields are present and a compressed rewrite would be required, conversion stops. Existing restrictions on sanitizing and encrypting compressed PDFs still apply.

### Document information after PDF conversion (#1163)

Transparency flattening, color conversion, PDF/A-2b and PDF/A-3b conversion, tagging and font embedding retain an existing `/Info` reference and both `/ID` values in the output trailer. The title and author can therefore be visible in a shared copy. These paths do not create a missing information dictionary or ID pair. A PDF/A title option controls the generated XMP metadata. Explicit metadata removal through `sanitizePdfDocument` remains separate.

### Document information after PDF edits (#1443)

Adding form fields, signing, appending DSS data, exporting searchable text, saving layer visibility, editing XFA data and converting XFA fields preserve the original title and author through a valid `/Info` reference in the final trailer. The reference can come from an earlier revision. Page labels and XFA data edits still refresh the second document ID. Check the document information before sharing edited copies.

Incremental form, signature, DSS and OCR writers can now address objects from supported cross-reference and object streams. The original revision stays in the file. Incomplete stream indexes stop the edit. Page label edits and XFA conversion still require ordinary objects.

## Rust compliance reports

When constructing `vellum_core`'s `PdfComplianceReport` with a Rust struct literal, initialize the new `unavailable_checks` field with `Vec::new()` or use `..PdfComplianceReport::default()`. The JSON field `unavailableChecks` is omitted when empty. Reports without that field still deserialize. See the [scanner limits and Worker selection](PDF_COMPLIANCE.md#dictionary-limits-and-scanner-selection) for details.

## PDF page links after merge and extraction

For PDFs, `mergeDocument` keeps the first document's title and author. `extractPages` carries over the source document's string entries from its unencrypted `/Info` dictionary, including the title and author. Review these values before sharing a copy. This operation does not sanitize the document. It does not transfer arbitrary referenced objects or synthesize document metadata for an encrypted source.

In a saved copy, local links keep their target when that page is included. If the selection repeats a target page, the link uses the first copy. A link to an excluded page is omitted. Any text or button artwork drawn into the underlying PDF page remains visible.

After a successful extraction, check `engine.getState().document?.warnings` on the source document. The viewer displays the warning in the document banner. A later successful extraction replaces the previous omission warning and retains unrelated warnings. Direct `PdfWorkerClient` users can supply a callback as the second argument of `extractPages(indices, onWarning)`.

The optional `OutlineItem.uri` field exposes HTTP and HTTPS bookmarks. The viewer applies `allowedLinkDomains` and dispatches the cancellable `vellum-external-link` event before navigating. For a document-level bookmark, the event's zero-based `pageIndex` identifies the current page. Blocked bookmarks keep their titles.

## PDF color conversion and transparency limits (#1404)

`convertPdfColorSpace` and `flattenPdfTransparency` track work per document. They throw `VellumError` with code `PDF_COLOR_LIMIT_EXCEEDED` and numeric `details.limit` when a limit is exceeded. Keep the original bytes and retry with a smaller document. No partial output is returned.

| `details.kind`                | Maximum per call                                                                       |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `inputBytes`, `objects`       | 128 MiB input, 262,144 objects                                                         |
| `streamBytes`, `contentBytes` | 16 MiB per decoded page or Form stream, 64 MiB combined                                |
| `resourceBytes`, `imageBytes` | 64 MiB of indirect resource and mask reads, 128 MiB of image decode work               |
| `steps`, `events`             | 2,097,152 tokens, references and replay steps combined, 262,144 cached painting events |

Shared drawing streams are decoded once and replayed in page order with each page's resources. Image work includes the reserved decoded size for each compressed image or mask attempt. Existing per-image format and dimension restrictions still produce warnings. If a solid backdrop cannot be determined the original soft mask is retained. These are work limits. Elapsed time varies by device.

## Grayscale print output (#1435)

`convertPdfColorSpace(bytes, "grayscale")` now converts CMYK fills and strokes, 8-bit CMYK images, and Separation colors with a type 2 tint function and a DeviceGray, DeviceRGB or DeviceCMYK alternate. Inline 8-bit RGB and CMYK images can use raw samples, ASCIIHexDecode or FlateDecode. CMYK uses a subtractive approximation. Check a print proof when tone matching matters.

Read `warnings` and `unconvertedCount` before reporting success. Unsupported spaces such as Indexed, other tint functions, explicit image decode tables and color-key masks retain their original color data. If an inline image boundary is uncertain or shared streams require conflicting edits, the affected drawing streams stay intact. Counts describe reported items and changed operators or images. They do not count visible regions or certify that the file is monochrome.

## XLSX Rust WASM-only Cutover (#3875)

XLSX parsing now runs exclusively through the Rust WASM (`VXW1`) binary path inside the dedicated Office Worker (Chrome, Safari/WebKit, Firefox) and Node `worker_threads`. The TypeScript XLSX parser and the 64 KiB XML routing fallback have been removed.

### Breaking changes

- **Required runtime assets for XLSX**: Deploy `vellum_core.wasm` and `vellum_core.mjs` under your configured `assetsPath` (defaults to `/vellum-assets`). When WASM assets cannot be loaded, opening an `.xlsx` file fails explicitly with `VellumError("WASM_LOAD_FAILED")` instead of silently falling back to a JS parser.
- **Removed legacy XLSX streaming exports**: `parseXlsxSharedStringsWithWasm`, `parseXlsxSheetWithWasm`, `WasmXlsxStreamCell`, `WasmXlsxStreamSheet`, and the raw C FFI symbols `_vellum_rs_parse_xlsx_shared_strings_xml` / `_vellum_rs_parse_xlsx_sheet_xml` have been removed. Use `XlsxDocumentAdapter` / `VellumEngine.openDocument()` (or `parseXlsxWorkbookFromWasm` in internal Worker contexts) instead.
- **Self-hosting checklist**: Run `pnpm build:wasm` (or `pnpm build:wasm:docker`) and copy `packages/core/assets/wasm/vellum_core.{wasm,mjs}` into `<public-root>/vellum-assets/wasm/` (see [SELF_HOSTING.md](./SELF_HOSTING.md)).

## DOCX Rust WASM-only Cutover (#3888)

DOCX parsing now runs exclusively through the Rust WASM (`VDW1`) binary path inside the dedicated Office Worker (Chrome, Safari/WebKit, Firefox) and Node `worker_threads`, matching all 4 golden parity baselines with 0 diffs. The combined XLSX+PPTX+DOCX `vellum_core.wasm` binary is **`1.53 MiB`** (`1,600,584` bytes).

### Breaking changes

- **Required runtime assets for DOCX**: Deploy `vellum_core.wasm` and `vellum_core.mjs` under your configured `assetsPath` (defaults to `/vellum-assets`). Missing WASM assets fail explicitly with `VellumError("WASM_LOAD_FAILED")`.
- **Removed legacy DOCX parser and helpers**: `packages/core/src/adapters/docx/docx-parser.ts`, dead zero-reference parser-only helpers (`docx-page/header/read-blocks.ts`, `docx-page/paragraph-media.ts`, `docx-para/numbering-pictures.ts`, `docx-para/property-revisions.ts`), `packages/core/src/adapters/office-wasm-helpers.ts`, and `packages/core/src/adapters/office-wasm-parity.ts` have been removed.
- **Removed streaming FFI exports**: `_vellum_rs_parse_docx_stream_xml` and `_vellum_rs_parse_pptx_slide_xml` have been removed from `vellum_core.wasm` and `office-wasm-bridge.ts`. Use `DocxDocumentAdapter` / `VellumEngine.openDocument()` (or `parseDocxDocumentFromWasm` in internal Worker contexts) instead.
