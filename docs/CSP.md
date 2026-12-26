# Content Security Policy and Trusted Types (#1001, #1165)

## Same-origin PDF deployment

Serve the production app, module Workers and runtime modules from the same origin.
Apply the policy to the HTML **and to Worker script responses**. A Worker has
[its own CSP](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers#content_security_policy).
The headers below cover opening, searching, marking up and saving the sample PDF.
They assume the standard production build and same-origin assets.

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Content-Security-Policy: default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; require-trusted-types-for 'script'; trusted-types lit-html vellum-host vellum-worker
```

The PDF text, search, annotation, form and link overlays set individual CSSOM
properties. Use external stylesheets for host styles. The viewer uses Lit's
constructed stylesheets and its `lit-html` policy. The PDFium ES module needs
WebAssembly compilation permission. It does not need JavaScript string evaluation.

## Set the policy before opening a document

Use the `trustedTypesPolicy` object property on a viewer or workspace, the
same prop on React and Vue wrappers, or the option on `new VellumEngine(...)`.
Keep one stable policy per instance. With declarative HTML, set it before
assigning `src`. It cannot be supplied through a string attribute.
A [Worker constructor](https://developer.mozilla.org/en-US/docs/Web/API/Worker/Worker)
under enforced Trusted Types needs the browser's native TrustedScriptURL.

```js
// Generate this set from the deployment manifest and the features you use.
// See tests/csp/main.ts for the Vite Worker entry URLs, including build hashes.
const allowed = new Set(
  [
    pdfWorkerUrl,
    regexWorkerUrl,
    "/vellum-assets/wasm/pdfium.mjs",
    "/vellum-assets/wasm/vellum_core.mjs",
    "/assets/layers.js",
    "/assets/attachments.js",
  ].map((path) => new URL(path, location.origin).href),
);
const policy = globalThis.trustedTypes?.createPolicy("vellum-host", {
  createScriptURL(input) {
    if (!allowed.has(input)) throw new TypeError("Unexpected module");
    return input;
  },
});
const viewer = document.createElement("vellum-viewer");
viewer.trustedTypesPolicy = policy;
document.body.append(viewer);
await viewer.loadDocument(file);
```

The host supplies an exact allowlist for its own build. Vellum never installs a
default policy. Without this option native Trusted Types enforcement can prevent
startup. An optional policy can also implement `createScriptURL` in browsers
without Trusted Types. The result must stringify to the same URL.

- Worker constructors check the emitted entry URL, including the nested regex
  Worker. Runtime imports check the actual PDFium, core and HWP module URLs.
  [Structured cloning](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm)
  cannot transfer a policy function. Each Worker asks its parent for approval
  over a private channel. Its local `vellum-worker` policy creates a native
  value only for the URL just approved. An unanswered request fails after 10 s.
- Bundled literal imports (adapters, PDF commands, panels and dialogs) check a
  **logical** module URL resolved against the importing module's `import.meta.url`
  before invoking the fixed import. For instance, the PDF tools request
  `./layers.js` and `./attachments.js`. The bundler selects the physical
  chunk or includes it in a static bundle. This check cannot control which
  bytes a bundler preloads. Keep the script CSP in place.
- Include additional Worker and module URLs for other document types and
  optional dialogs. The standalone async visual diff accepts the same policy
  in its options. With no Office digests, the bounded JS fallback remains
  available when the Office Worker cannot start.

## Optional asset digests

See [runtime asset integrity](./SECURITY.md) for the supported filenames.
When a digest is supplied for a **JavaScript module**, its Worker imports the
checked bytes through a temporary blob URL. The Worker's `script-src` must
also allow `blob:`, and a supplied host policy must approve that temporary
URL. The same-origin example above intentionally excludes this mode. A
blocked import fails required initialization. A digest for a **WASM binary**
alone does not require blob script permission.

## Helpers that require direct calls

CSP does not invoke `isAllowedInlineDocumentResource`,
`sanitizeDocumentSvgExternalRefs`, `isForbiddenPdfAction`,
`verifyRedactionIntegrity` or `scrubPdfMetadataBytes`. These are separate
helpers. See [their scope and limitations](./SECURITY.md) before using
them. Saving a PDF does not guarantee metadata removal.

## Scope and verification

Some optional surfaces still use inline styles. Content editing and reflow,
DOCX editing and review, DICOM playback, the media viewer and presence indicators
can require `style-src-attr 'unsafe-inline'`. The separate print document uses
a style block that requires a matching hash or
`style-src-elem 'self' 'unsafe-inline'`. Printing also writes
HTML and is outside this Trusted Types example. Keep those features disabled
under this baseline or isolate them according to the host's requirements.
Development servers and third-party plugins may have their own requirements.

Build the SDK and provision the demo's WASM assets, then run
`pnpm exec playwright test --config playwright-csp.config.ts`. To test installed Google Chrome, use
`VELLUM_TEST_CHROME=1 pnpm exec playwright test --config playwright-csp.config.ts`.
The production-preview test compares the same Korean PDF in two fresh contexts,
checks first-page text bounds within one CSS pixel, exercises ordinary and
regex search, draws a rectangle and inspects the downloaded PDF. It also
checks policy calls and counts browser-reported page violations.
