# HWP (`@rhwp/core`) WebFont / CDN Constraints & Rendering Limitations

This document tracks the font, COOP/COEP, and layout constraints of Vellum's HWP 5.0 / HWPX / HML viewer (`HwpWasmDocumentAdapter`, powered by MIT [`@rhwp/core`](https://github.com/edwardkim/rhwp)) and summarizes how Phase 16 resolves self-hosted and CDN webfont loading.

## 1. Resolution Status (Phase 16)

Phase 16 implemented **Option B (fetch + inline base64 `@font-face` SVG injection)** from issue `#97`:

- **`packages/core/src/fonts/font-manifest.ts`**: PDFTron-style `fonts.json` manifest parser supporting `exact`, `wildcard`, and `regex` `matchPatterns` plus `DEFAULT_KOREAN_FONT_PATTERNS` fallback matching.
- **`packages/core/src/fonts/font-loader.ts`**: `WebFontLoader` lazily fetches only the webfonts referenced by the opened document, caches binary font payloads, and falls back gracefully on HTTP 404 or decode failures.
- **`packages/core/src/adapters/hwp-adapter.ts`**: Extracts font families referenced in `@rhwp/core` SVG output and injects matched fonts as base64 `data:` `@font-face` rules inside `<defs><style>` prior to `<img>` → `<canvas>` rasterization, bypassing the browser restriction that blocks external stylesheet `@font-face` references inside SVG images.
- **Verification**: `tests/e2e/custom-fonts.spec.ts` verifies on-demand fetching and unused font exclusion across both DOCX and HWP on `chromium` and `webkit`.

## 2. Format & Environment Constraints

### Embedded Fonts Absent in HWP Files

Unlike most PDFs, `.hwp` binaries typically record **font family names only** without embedding font glyph tables. When documents reference proprietary or OS-absent Korean fonts (e.g., 함초롬바탕, 한컴바탕, HY견명조), substitution fonts may introduce slight glyph-width, kerning, or line-wrap differences unless matching open-license fonts are mapped via `customFontUrl` / `fonts.json`.

### COOP / COEP (`require-corp`) & CDN Fonts

When `SharedArrayBuffer` is enabled, host apps serve:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

- External CDN webfonts (Google Fonts, jsDelivr, etc.) must send permissive CORS/CORP headers (`Cross-Origin-Resource-Policy: cross-origin` + `Access-Control-Allow-Origin`).
- For air-gapped, intranet, or offline deployments, self-host font binaries under `assetsPath/fonts/` and point `<vellum-viewer custom-font-url="...">` to your `fonts.json` directory.

### Remaining Upstream `@rhwp/core` Limitations

- **DRM & Legacy HWP 3.0**: DRM-protected documents and encrypted uncompressed HWP 3.0 documents are unsupported.
- **Hancom-Specific Objects**: Specialized objects such as WordArt (글맵시), embedded OLE objects, and complex overlapping multi-column layouts may differ slightly from desktop Hancom Office.
- **Metrics Timing**: First-frame line-wrap metrics inside `@rhwp/core` use `OffscreenCanvas` `measureTextWidth` inside the Worker; exact parity with a custom font depends on providing equivalent font metrics through `fonts.json`.

## 3. Showing the export report

The standalone `<vellum-hwp-editor>` emits `hwp-export` for HWP, HWPX and HML. Register the listener **directly on the editor** and read `event.detail` synchronously, before the first `await`. Pass the report back to the same editor using the request ID from the event.

```ts
import type { HwpExportEventDetail } from "@vellum-sdk/ui";

editor.addEventListener("hwp-export", async (event) => {
  const detail = (event as CustomEvent<HwpExportEventDetail | null>).detail;
  if (!detail) return;
  const { requestId, format, password, includeReport } = detail;
  const result = await adapter.exportDocument({ format, password, includeReport });
  editor.setExportReport(requestId, result.contentLoss);
  // Save result.bytes using the host application's normal download flow.
});
```

### Migrating delegated listeners (#1386)

Move any `hwp-export` listener on a container, `document` or `window` to each editor instance. The event no longer bubbles or crosses a shadow boundary, even when the password field is empty. In light DOM, an ancestor's capture listener may still observe the event type with `detail === null`. After dispatch, reading `detail` from a retained event also returns `null`. Keep the event data and password out of logs, analytics and persistent state.

The editor clears its password field before dispatching any export and when disconnected. Enter the password again for each attempt, including retries. The current HML writer does not apply passwords. The `hwp-export-pdf` event carries only `hasUnappliedChanges`. Both `hwp-export-pdf` and `hwp-edit` continue to bubble across shadow boundaries.

### Interpreting the report

Pass `null` through unchanged when the export succeeded without a report. An empty `items` list means the report flagged no warnings. Neither outcome guarantees that all formatting and objects survived conversion. Handle export failures separately in the host.

Starting another export, including PDF conversion, clears the banner and invalidates earlier request IDs. The legacy `contentLossWarnings` property still displays a list of warnings. Assigning an empty array to that property clears the banner.

## 4. Related References

- [`packages/core/src/fonts/font-manifest.ts`](../packages/core/src/fonts/font-manifest.ts)
- [`packages/core/src/fonts/font-loader.ts`](../packages/core/src/fonts/font-loader.ts)
- [`packages/core/src/adapters/hwp-adapter.ts`](../packages/core/src/adapters/hwp-adapter.ts)
- [`tests/e2e/custom-fonts.spec.ts`](../tests/e2e/custom-fonts.spec.ts)
- Issue `#97`
