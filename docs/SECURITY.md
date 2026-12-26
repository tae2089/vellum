# Vellum Enterprise Security Guide

This guide documents Vellum's defense-in-depth security model for rendering untrusted documents inside authenticated SaaS applications (Phase 41, `#1040`–`#1044`).

## 1. Strict Content Security Policy (No `'unsafe-eval'`)

`native/build-wasm.sh` wraps PDFium as an ES module (`pdfium.mjs`) loaded via native `import()`, eliminating dynamic `new Function` evaluation.

See the [tested same-origin PDF headers and host policy](./CSP.md) for
`style-src 'self'`, Trusted Types, Worker responses and optional-feature limits.
Set the viewer or engine policy before loading the first document.

### Office runtime assets

DOCX, PPTX and XLSX check `assetsPath` against the same origin policy as PDF, HWP and
`preloadVellum()`. A disallowed origin fails the load with `WASM_LOAD_FAILED` before
Worker initialization. Use `allowedAssetOrigins` to allow a specific HTTPS origin.

For Office, `VellumEngine` accepts optional SHA-256 hex digests in `assetIntegrity`
under `vellum_core.wasm` and `vellum_core.mjs`. Only files with configured digests
are checked. The Office Worker compiles the verified binary and imports a verified
module from a temporary blob URL when the module digest is set. If the Worker CSP
disallows that import, or a check fails, Office keeps its built-in JavaScript parser.
The JavaScript parser also handles requests during warm-up and on WebKit.

## 2. Document resource and action helpers

These are opt-in functions exported by `@vellum/core`. Calling a helper checks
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

## 3. Redaction Integrity & Metadata Scrubbing

- The frame forwards `scrubMetadata` to `saveDocument`. The current PDF writer does not apply this flag (#1159). A successful save provides no guarantee of metadata removal. The standalone byte helper has known limitations (#1154, #1161).
- Run `verifyRedactionIntegrity(savedBytes, redactedTerms)` after save to detect leaked plaintext terms or incremental `%%EOF` updates.

## 4. Optional Separate-Origin Iframe Isolation (`<vellum-sandboxed-viewer>`)

Use a dedicated, cookie-free HTTPS origin, for example `https://viewer-sandbox.example.com`.
Bundle the `embed.html` example shipped in `@vellum/ui` with your application bundler.
Replace `https://app.example.com` with the fixed origin of the parent application.
Serve the resulting HTML, scripts, Workers and `/vellum-assets/wasm/` on the viewer
origin. Keep the parent origin in deployment configuration and avoid redirects.
The frame calls `installSandboxFrame(viewer, hostOrigin)`, which returns a cleanup
function for apps that unmount the viewer.

Import `@vellum/ui` in the host, then add this element.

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
