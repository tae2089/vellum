# Vellum Enterprise Security Guide

This guide documents Vellum's defense-in-depth security model for rendering untrusted documents inside authenticated SaaS applications (Phase 41, `#1040`–`#1044`).

## 1. Strict Content Security Policy (No `'unsafe-eval'`)

`native/build-wasm.sh` wraps PDFium as an ES module (`pdfium.mjs`) loaded via native `import()`, eliminating dynamic `new Function` evaluation.

See the [tested same-origin PDF headers and host policy](./CSP.md) for
`style-src 'self'`, Trusted Types, Worker responses and optional-feature limits.
Set the viewer or engine policy before loading the first document.

### Runtime asset integrity (#1159)

Pass `assetIntegrity` to `new VellumEngine(...)`. The engine snapshots the map
when opening a document. Keys are **filenames** and values are SHA-256 hex
digests (64 characters, optionally prefixed with `sha256-` or `sha256:`).
Use a trusted release manifest from `scripts/generate-asset-manifest.mjs` for
the exact bytes served by the deployment. Remove the manifest's `wasm/`
prefix from each key. A new build requires new digests.

| Load path                             | Recognized files                                                   |
| ------------------------------------- | ------------------------------------------------------------------ |
| PDF, including progressive streaming  | `pdfium.mjs`, `pdfium.wasm`, `vellum_core.mjs`, `vellum_core.wasm` |
| HWP Worker                            | `rhwp.js`, `rhwp_bg.wasm`                                          |
| Office Worker for DOCX, PPTX and XLSX | `vellum_core.mjs`, `vellum_core.wasm`                              |

Only specified files for the selected runtime are checked. Other keys have no
effect. Prefer `pdfium.mjs`. The legacy `pdfium.js` key, if supplied alone, is
checked against the deployed **module**. Omit that legacy key when using a
manifest with both entries. These checks do not cover the SDK bundle, Worker
entry scripts, fonts, document data or third-party adapters.

The Worker imports checked scripts through temporary blob URLs and initializes
WASM from the verified bytes or a compiled module. See the
[deployment requirements](./CSP.md) and the
[Emscripten module API](https://emscripten.org/docs/api_reference/module.html).
A missing response, failed HTTP status, invalid digest or mismatch for a
configured file fails the open with `WASM_LOAD_FAILED`. Opening a replacement
does not discard the active document on failure.

Office waits for required verification before dispatching the first document.
The dedicated Office Worker runs on Chromium, WebKit (Safari), Firefox, and Node
`worker_threads`. XLSX parsing executes exclusively in Rust WASM (`vellum_core.wasm`)
with no JavaScript parser fallback — missing or unverified WASM assets fail with
`WASM_LOAD_FAILED`. For DOCX and PPTX without a configured Office digest, optional
warm-up and JavaScript fallback remain available on hosts without Workers. Use
`allowedAssetOrigins` to permit a specific HTTPS asset origin. Preloading only
warms the cache. A successful preload does not verify a later document load.

## 2. Document resource and action helpers

These are opt-in functions exported by `@vellum-sdk/core`. Calling a helper checks
only its input. It does not intercept requests from every adapter or host.

- `isAllowedInlineDocumentResource(value)` recognizes the inline base64 PNG,
  JPEG and WebP URL forms. The caller remains responsible for image decoding.
- `sanitizeDocumentSvgExternalRefs(xml)` uses [saxes](https://github.com/lddubeau/saxes)
  in namespace mode and serializes a static drawing from approved XML elements
  and attributes. Browser builds must bundle the CommonJS parser dependency. It retains common geometry, labels, simple paint and gradients.
  SVG [references](https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Attribute/href)
  are limited to local fragments for `use` and gradients, local paint and clipping IDs, and the
  inline image forms above for `image`. The output omits CSS declarations, style
  elements, classes, animations, event handlers and unknown subtrees. This can
  change visual styling and reveal objects hidden only by CSS. Render the result as a standalone image. Avoid placing
  its IDs in a host document where they can interact with other elements.
  An empty result means there is no usable drawing. Skip the preview in that case.
  Malformed XML, document type declarations, non-SVG roots and documents over
  4,194,304 UTF-16 code units (input or output), 50,000 elements or 128 levels are rejected.
- `isForbiddenPdfAction(action)` returns false for a local `GoTo` without a URL,
  or `URI` with a parseable HTTP(S), mail or telephone target. Missing and unknown
  action types are rejected. Apply any host domain restrictions separately.

`scripts/check-boundaries.mjs` Rule 9 rejects `eval()`, `new Function()`,
`unsafeHTML` and `.innerHTML =` in package sources.

## 3. Saving and manual post-save checks

An ordinary save, including a sandbox frame save, **can retain document
metadata**. Metadata removal is unsupported. The former save option and the
argument to `requestSaveDocument()` have been removed. A legacy JavaScript
caller explicitly requesting removal receives `PAGE_OPERATION_FAILED` without
a saved document. A legacy false value is treated as an ordinary save.
Update the host and frame together.

The following exported helpers require an explicit call. The engine does not
automatically run them on redaction or save.

- `verifyRedactionIntegrity(bytes, terms)` returns `status: "clean" | "leaked" | "unverified"`,
  `clean`, `leakedTerms`, `hasIncrementalUpdates`, `unverifiedReasons`,
  `inspectedStreams`, and `uninspectedStreams`. It inspects raw bytes, UTF-8 text,
  dictionary strings (literal/hex/UTF-16), decompressed `/FlateDecode` and
  `/ASCIIHexDecode` streams, `/ObjStm` payloads, `TJ` arrays, and `/ToUnicode`
  CMaps. Whenever any region cannot be inspected (encryption, unknown structure,
  unsupported filters, failed decompression, unmapped CID fonts, or incremental
  updates), it reports `status: "unverified"` with `clean: false`. Image pixel
  content is not OCR-scanned.
- `scrubPdfMetadataBytes(bytes)` scrubs only the active trailer `/Info` dictionary
  (literal, hex, and unshared indirect string references) and XMP `/Metadata`
  streams, leaving bookmarks and other objects intact. It space-pads values in
  place to preserve exact byte offsets and xref validity (rebuilding xref only if
  a compressed `/FlateDecode` XMP stream changes length). It throws `VellumError`
  (`PAGE_OPERATION_FAILED`) on encrypted, unknown-state, `/ObjStm`, `/XRef`, or
  unsupported metadata stream inputs rather than returning original bytes.

### Annotation store limits

The PDF Worker accepts up to 5,000 active annotations and 20 MiB of image
data URLs across signatures and stamps in one document. The image total
counts stored UTF-8 bytes including URL prefixes and base64. The same limits
apply to an incoming batch and to the final list after replacing matching
IDs. A rejected import preserves annotations, undo and redo. The last 200
changes are undoable, with the oldest dropped first. These bounds do not
cover the memory used by temporary parsing buffers or history snapshots.

The SDK rejects excess additions and updates with `ANNOTATION_FAILED` and
XFDF imports with `XFDF_IMPORT_FAILED`. Rust callers can use `try_add`,
`try_update`, `try_merge_all` and `try_replace_all` for a reason. The
convenience methods return an empty ID for a rejected add and `false` for a
rejected update, merge or replacement. The last two formerly returned `()`.

Rebuild and deploy `vellum_core.wasm` and `vellum_core.mjs` together with
the SDK. Older binaries do not enforce these history limits. For modules
without per-page import, the SDK stages XFDF and checks limits before writing.
That legacy API cannot commit a replacement as a single undoable operation.

### Prepare a JPEG stamp before adding the annotation

Call `createJpegStampCopy(source)` from `@vellum-sdk/core` before creating a stamp.
It decodes the image using its orientation and encodes the resulting pixels as
a new JPEG. This avoids copying the source JPEG's EXIF fields into the stamp.
The original file is unchanged. Existing annotations and images passed directly
to `addAnnotation()` or saved in a PDF do not go through this step automatically.

```ts
import { createJpegStampCopy, type AnnotationKind } from "@vellum-sdk/core";

async function jpegStamp(source: Blob | Uint8Array): Promise<AnnotationKind> {
  const { imageDataUrl } = await createJpegStampCopy(source);
  return { type: "stamp", label: "Reviewed", imageDataUrl };
}
```

Use the returned kind only after the promise resolves. The copy also reports
its oriented `width` and `height` in pixels. Review the copy before sharing.
JPEG re-encoding is lossy, and visible text or identifying details in the
background remain in the pixels.

The browser must support `createImageBitmap` with `imageOrientation: "from-image"`
and JPEG encoding from an `OffscreenCanvas` 2D context. The helper accepts
8-bit JPEGs (SOF0, SOF1 or SOF2) up to 20 MiB and 16,777,216 pixels. The
complete output data URL, including its prefix and base64 text, must fit the
existing annotation limit of 2,097,152 characters. Unsupported inputs, missing
browser capabilities and conversion failures reject with a `VellumError`
whose code is `JPEG_STAMP_COPY_FAILED`. Stop the insertion on failure. The
helper never returns the original image as a fallback.

### Generic PDF download names

Enable `generic-download-names` on `<vellum-viewer>` or `<vellum-workspace>`
to omit the source title, path and page number from the suggested filename.
Use the Boolean property `genericDownloadNames` in JavaScript, React or Vue.
A generic name is used if enabled when the action starts or immediately
before the viewer triggers the download.

| Viewer action        | Default for `report.pdf` | With the option |
| -------------------- | ------------------------ | --------------- |
| Save PDF             | `report-edited.pdf`      | `edited.pdf`    |
| Flatten PDF          | `report-edited.pdf`      | `flattened.pdf` |
| Save with encryption | `report-edited.pdf`      | `encrypted.pdf` |
| Extract page 2       | `report-p2-edited.pdf`   | `extracted.pdf` |

The option changes only the suggested name. It leaves the original title,
viewer display, PDF content and internal metadata unchanged. Hosts that save
bytes from `saveDocument()`, `extractPages()` or `vellum-pdf-save` choose their
own filenames. Attachment and XFDF downloads are independent.

### Generic print title

Enable `generic-print-title` on `<vellum-viewer>` or `<vellum-workspace>`,
or set `genericPrintTitle` to `true` in JavaScript, React or Vue. Vellum
sets the temporary print HTML title to `문서` for Korean or `Document` for
English. By default the print frame uses the original title, falling back
to `Document` for an empty title. Set the option on the viewer **inside**
a sandbox frame to apply it to `requestPrint()` as well.

The option is independent of download names and workspace tab labels. It
leaves the viewer title, original PDF metadata, printed page images, page
selection and annotation settings unchanged. The browser and operating
system choose the final print job name.

### Share selected key-value pairs

`selectedKeyValuesToJson` from `@vellum-sdk/core` returns a JSON array of
`{ pageIndex, key, value }` rows. Specify a zero-based page for each key or
explicitly use `"all"` for that key on every page.

```ts
import { extractStructuredData, selectedKeyValuesToJson } from "@vellum-sdk/core";

const result = extractStructuredData(spans);
const json = selectedKeyValuesToJson(result, [
  { key: "Invoice No", pageIndex: 0 },
  { key: "Currency", pageIndex: "all" },
]);
```

Keys must match the extracted text exactly, including case and whitespace.
A page index must be a nonnegative safe integer. Invalid page indices are
ignored in both rules and source rows, even with an all-pages selection.
An empty selection or no matching rows produces `[]`. Each matching row
appears once in extraction order, even if several rules match it. Repeated
keys on the same page keep **all** their values, including identical rows.
Review those values before sharing. No tables, ungrouped rows or extra
properties are included. The input stays intact and `structuredDataToJson(result)`
continues to serialize the full result.

### Integration checks

Run `tests/e2e/pdf-asset-integrity.spec.ts`, `hwp-asset-integrity.spec.ts` and
`office-assets.spec.ts` for the engine-to-loader path. The separate CSP suite
checks host approvals in production. The save and sandbox tests exercise the
public save contract and frame protocol. The document allowlist tests call
the resource helpers directly. They do not demonstrate automatic enforcement
inside every adapter.

## 4. Optional Separate-Origin Iframe Isolation (`<vellum-sandboxed-viewer>`)

Use a dedicated, cookie-free HTTPS origin, for example `https://viewer-sandbox.example.com`.
Bundle the `embed.html` example shipped in `@vellum-sdk/ui` with your application bundler.
Replace `https://app.example.com` with the fixed origin of the parent application.
Serve the resulting HTML, scripts, Workers and `/vellum-assets/wasm/` on the viewer
origin. Keep the parent origin in deployment configuration and avoid redirects.
The frame calls `installSandboxFrame(viewer, hostOrigin)`, which returns a cleanup
function for apps that unmount the viewer.

Import `@vellum-sdk/ui` in the host, then add this element.

```html
<vellum-sandboxed-viewer
  sandbox-src="https://viewer-sandbox.example.com/embed.html"
  sandbox-origin="https://viewer-sandbox.example.com"
></vellum-sandboxed-viewer>
```

`sandbox-src` must be an absolute HTTP(S) URL on `sandbox-origin`, separate from the
host. The element emits `sandbox-error` and renders no frame for invalid settings.
Both sides check the other window, its origin, the channel, version and fields of
each message. They use an [explicit target origin](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage).

The [iframe sandbox](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox)
uses `allow-scripts` for the viewer, `allow-same-origin` to keep its dedicated origin,
`allow-downloads` for user downloads and `allow-modals` for printing. It delegates
`cross-origin-isolated` to the frame. Include the viewer origin in the host's
`frame-src` policy and, if present, its `Permissions-Policy` allowlist for
`cross-origin-isolated`. Serve both documents with the following response headers.

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

On the **embed HTML response only**, allow embedding and
[restrict ancestors](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors)
to the host. Combine this directive with the frame's own CSP. Bundle inline code
and styles into same-origin files or supply matching nonces under a strict CSP.

```http
Cross-Origin-Resource-Policy: cross-origin
Content-Security-Policy: frame-ancestors https://app.example.com
```

The host can call these methods as soon as the element is configured.

```ts
const box = document.querySelector("vellum-sandboxed-viewer")!;
box.addEventListener("sandbox-error", () => showError());
try {
  box.loadDocumentBytes(pdfBytes, "report.pdf");
  const saved = await box.requestSaveDocument();
  await storeDocument(saved);
  box.requestPrint();
} catch (error) {
  handleSaveFailure(error);
}
```

- Requests made before `sandbox-ready` wait in order. The frame serializes open,
  save and print. Listen for `sandbox-document-loaded` or `sandbox-error` and
  compare `event.detail.requestId` with the ID returned by `loadDocumentBytes`.
  Treat IDs as opaque values. Each viewer has its own sequence, which continues
  across frame replacements. A viewer accepts events only from its current frame,
  including when another viewer uses the same origin and URL.
  Printing has no completion response. A print request cannot confirm physical output.
- Save returns a `Promise<Uint8Array>`. A matching frame error, removing the host
  element or changing the frame URL rejects it immediately. If only the receiver
  is disposed, the host times out. The default deadline is 30 seconds from the
  call, including readiness.
  Set `save-timeout-ms` to change the save deadline. Timed-out queued requests
  are discarded. A request already delivered to the frame can still finish.
- The host accepts up to 64 pending requests, 100 MiB per document and 100 MiB
  total for queued input buffers. The ready wait for open and print is 30 seconds.
  Limit file names, titles, passwords and messages to 1,024 UTF-16 units, MIME
  types to 256 and request IDs to 128. Keep document bytes and event details out
  of logs.

## 5. PDFium & WASM Dependency Update Procedure

1. Update `PDFIUM_TAG`, `PDFIUM_VERSION`, and `PDFIUM_SHA256` in `native/build-wasm.sh`.
2. Rebuild with `bash native/build-wasm.sh` (or Docker builder) and regenerate asset hashes with `node scripts/generate-asset-manifest.mjs`.
3. Run `pnpm verify` and `security-audit.yml` (`cargo audit` + `security-regressions.spec.ts`).
