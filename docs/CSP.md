# Strict CSP & Trusted Types Guide (#1001)

Vellum supports strict Content Security Policy configurations. When hosting `<vellum-viewer>` in enterprise environments:

## Recommended Baseline Headers

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data: blob:;
```

## Notes

- **Trusted Types**: Provide an optional `trustedTypesPolicy` (`createScriptURL` / `createScript`) when calling `loadPdfiumModule` in environments enforcing `require-trusted-types-for 'script'`.
- **`'unsafe-eval'` removal**: Implemented in Phase 41 (`#1041`) via `pdfium.mjs` ES module wrapper and native `import()` in `packages/core/src/worker/pdfium-loader.ts`. See [`docs/SECURITY.md`](./SECURITY.md) for full enterprise isolation guidance.
- **Inline styles**: Avoid untrusted inline style injection; host apps should keep `style-src 'self'`.
