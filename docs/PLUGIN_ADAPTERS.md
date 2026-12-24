# Custom Plugin `DocumentAdapter` Guide (CAD / DICOM / Domain Formats)

Vellum keeps its core bundle lightweight by registering extension formats (such as CAD DXF/DWG and medical DICOM) as **lazy-loaded `DocumentAdapter` plugins** instead of forcing them into the initial bundle.

## Reference Adapters

`@vellum/core` ships two zero-dependency reference adapters in `packages/core/src/adapters/extension-plugins.ts`:

- **`DxfCadDocumentAdapter`** (`id: "dxf-cad"`): Parses ASCII DXF 2D entities (`LINE`, `CIRCLE`, `ARC`, `TEXT`) with bounding-box auto-fit onto a 2D `<canvas>`.
- **`DicomDocumentAdapter`** (`id: "dicom"`): Parses DICOM Part 10 (`DICM` preamble) Explicit VR Little Endian tags (`Rows`, `Columns`, `BitsAllocated`, `WindowCenter`, `WindowWidth`, `PixelData`) with 8/16-bit grayscale windowing.

## Registering Lazy-Loaded Adapters

```ts
import { VellumEngine } from "@vellum/core";

const engine = new VellumEngine({ assetsPath: "/vellum-assets" });

// Register only when the host application enables CAD / DICOM support
const { DxfCadDocumentAdapter, DicomDocumentAdapter } = await import("@vellum/core");

engine.registerAdapter(new DxfCadDocumentAdapter());
engine.registerAdapter(new DicomDocumentAdapter());
```

## Implementing a Custom Adapter

Every plugin implements the `DocumentAdapter` interface from `@vellum/core`:

1. `id`: Unique identifier string (e.g., `"dwg-wasm"`).
2. `canHandle(mimeType, fileName, bytes)`: Return `true` based on MIME type, extension, or magic bytes.
3. `load(source, options)`: Parse metadata/pages and return `DocumentInfo`. Heavy engines (e.g. DWG/STEP WASM) should be initialized lazily inside a Dedicated Web Worker.
4. `renderPage(pageIndex, canvas, options)`: Draw the requested page scaled by `options.scale` and `options.devicePixelRatio`.
5. `getPageText?(pageIndex)` (optional): Return selectable/searchable `PageTextContent`.
6. `dispose()`: Release bitmaps, workers, and WASM memory handles.
