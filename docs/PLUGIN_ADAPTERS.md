# Custom Plugin `DocumentAdapter` Guide (CAD / DICOM / Domain Formats)

Vellum keeps its core bundle lightweight by registering extension formats (such as CAD DXF/DWG and medical DICOM) as **lazy-loaded `DocumentAdapter` plugins** instead of forcing them into the initial bundle.

## Reference Adapters

`@vellum-sdk/core` ships two zero-dependency reference adapters split into dedicated modules (re-exported via `packages/core/src/adapters/extension-plugins.ts` for backward compatibility):

- **`DxfCadDocumentAdapter`** (`packages/core/src/adapters/dxf-adapter.ts`, `id: "dxf-cad"`): Parses ASCII DXF 2D entities (`LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `TEXT`) with layer metadata, layer extraction (`extractDxfLayers`), and visibility filtering (`filterDxfByLayers`, `getLayers`, `setVisibleLayers`).
- **`DicomDocumentAdapter`** (`packages/core/src/adapters/dicom-adapter.ts`, `id: "dicom"`): Parses DICOM Part 10 (`DICM` preamble) Explicit VR Little Endian tags (`Rows`, `Columns`, `BitsAllocated`, `PixelRepresentation`, `WindowCenter`, `WindowWidth`, `RescaleSlope`, `RescaleIntercept`, `PixelData`) with 8/12/16-bit Window/Level LUT mapping (`applyDicomWindowLevel`, `setWindowLevel`) and calibrated Hounsfield Unit readout (`readDicomHounsfieldUnit`, `readHounsfieldUnit`).

## Registering Lazy-Loaded Adapters

```ts
import { VellumEngine } from "@vellum-sdk/core";

const engine = new VellumEngine({ assetsPath: "/vellum-assets" });

// Register only when the host application enables CAD / DICOM support
const { DxfCadDocumentAdapter, DicomDocumentAdapter } = await import("@vellum-sdk/core");

engine.registerAdapter(new DxfCadDocumentAdapter());
engine.registerAdapter(new DicomDocumentAdapter());
```

## Implementing a Custom Adapter

Every plugin implements the `DocumentAdapter` interface from `@vellum-sdk/core`:

1. `id`: Unique identifier string (e.g., `"dwg-wasm"`).
2. `canHandle(mimeType, fileName, bytes)`: Return `true` based on MIME type, extension, or magic bytes.
3. `load(source, options)`: Parse metadata/pages and return `DocumentInfo`. Heavy engines (e.g. DWG/STEP WASM) should be initialized lazily inside a Dedicated Web Worker.
4. `renderPage(pageIndex, canvas, options)`: Draw the requested page scaled by `options.scale` and `options.devicePixelRatio`.
5. `getPageText?(pageIndex)` (optional): Return selectable/searchable `PageTextContent`.
6. `dispose()`: Release bitmaps, workers, and WASM memory handles.
