# Vellum Enterprise Security Guide

This guide documents Vellum's defense-in-depth security model for rendering untrusted documents inside authenticated SaaS applications (Phase 41, `#1040`–`#1044`).

## 1. Strict Content Security Policy (No `'unsafe-eval'`)

`native/build-wasm.sh` wraps PDFium as an ES module (`pdfium.mjs`) loaded via native `import()`, eliminating dynamic `new Function` evaluation.

```http
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self';
```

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

## 2. Document Internal Resource & SSRF Blocking

- Embedded resources inside parsed documents (SVG, DOCX, PPTX, XFA, EML, glTF) are validated by `isAllowedInlineDocumentResource()` — only inline `data:image/{png,jpeg,webp};base64,...` is allowed.
- `sanitizeDocumentSvgExternalRefs()` strips `<script>`, `<foreignObject>`, inline `on*` handlers, and external/relative `href`/`xlink:href`/`src`.
- `isForbiddenPdfAction()` blocks `javascript:`, `data:`, `file:`, `Launch`, `SubmitForm`, and `GoToR`.
- `scripts/check-boundaries.mjs` **Rule 9** rejects `eval()`, `new Function()`, `unsafeHTML`, and `.innerHTML =` in CI.

## 3. Redaction Integrity & Metadata Scrubbing

- Pass `scrubMetadata: true` in `SaveDocumentOptions` and run `scrubPdfMetadataBytes()` to wipe `/Info` fields (`/Title`, `/Author`, `/Subject`, `/Keywords`, `/Creator`, `/Producer`) and `<x:xmpmeta>` streams.
- Run `verifyRedactionIntegrity(savedBytes, redactedTerms)` after save to detect leaked plaintext terms or incremental `%%EOF` updates.

## 4. Optional Separate-Origin Iframe Isolation (`<vellum-sandboxed-viewer>`)

Host untrusted documents on a dedicated cookie-free origin (e.g. `https://viewer-sandbox.example.com`) and embed via:

```html
<vellum-sandboxed-viewer
  sandbox-src="https://viewer-sandbox.example.com/embed.html"
  sandbox-origin="https://viewer-sandbox.example.com"
></vellum-sandboxed-viewer>
```

All `postMessage` frames are validated via `isTrustedSandboxOrigin()` and `isSandboxFrameMessage()`.

## 5. PDFium & WASM Dependency Update Procedure

1. Update `PDFIUM_TAG`, `PDFIUM_VERSION`, and `PDFIUM_SHA256` in `native/build-wasm.sh`.
2. Rebuild with `bash native/build-wasm.sh` (or Docker builder) and regenerate asset hashes with `node scripts/generate-asset-manifest.mjs`.
3. Run `pnpm verify` and `security-audit.yml` (`cargo audit` + `security-regressions.spec.ts`).
