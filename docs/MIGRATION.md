# Migrating to Vellum from Commercial PDF Viewers

This guide maps common commercial web PDF viewer options (e.g. Nutrient / PSPDFKit / Apryse WebViewer) to Vellum's open-source SDK (`@vellum/core`, `@vellum/ui`, `@vellum/react`, `@vellum/vue`).

## 1. Non-COOP/COEP Default Mode (`#1036`)

Vellum executes PDFium and Rust WASM inside a Dedicated Web Worker using `Transferable` `ArrayBuffer` messages by default. Host apps **no longer need** `Cross-Origin-Opener-Policy` or `Cross-Origin-Embedder-Policy` headers for PDF rendering, search, redaction, or saving.

- Set `requireCrossOriginIsolated: true` in `EngineOptions` only if your deployment explicitly wants to enforce COOP/COEP for optional `SharedArrayBuffer` acceleration.

## 2. Option Mapping Table

| Commercial Viewer Concept             | Vellum Option / API                               | Notes                                                                                                           |
| ------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Background asset preload              | `preloadVellum({ assetsPath })`                   | Prefetches `pdfium.mjs`, `pdfium.wasm`, `vellum_core.mjs` and `vellum_core.wasm` once per base URL              |
| Korean font fallback                  | `customFontUrl` + `fonts.json`                    | Matches `DEFAULT_KOREAN_FONT_PATTERNS` (`Malgun*`, `Gulim*`, `Batang*`, etc.)                                   |
| Disable interactive forms             | `disableForms` / `disable-forms`                  | Hides the form layer and removes its controls from keyboard navigation. Ignores changes from inactive controls. |
| Disable text selection                | `disableTextSelection` / `disable-text-selection` | Disables selection in the page text layer. Search and SDK text extraction remain available.                     |
| Keep annotation/redaction tool active | `keepSelectedTool` / `keep-selected-tool`         | Defaults to false. A completed placement returns to Select. Set to true for repeated placements.                |
| Redaction fill / outline color        | `redactionFillColor` / `redactionOutlineColor`    | Styles pending marks with a dashed outline and translucent fill (28% during a drag and 22% after placement).    |
| Disable right-click save menu         | `disableContextMenu` / `disable-context-menu`     | Blocks browser `contextmenu` events inside `<vellum-viewer>`                                                    |

These are viewer controls. A visible redaction mark still has underlying content until you apply redactions. The preview colors do not change the applied PDF. In HTML use `redaction-fill-color` and `redaction-outline-color`.

## 3. React & Vue Example

```tsx
import { preloadVellum } from "@vellum/core";
import { VellumViewer } from "@vellum/react";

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
