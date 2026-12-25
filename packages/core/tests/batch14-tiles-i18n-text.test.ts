import { describe, expect, it, vi } from "vitest";
import { PdfWasmDocumentAdapter } from "../src/adapters/pdf-wasm-adapter.js";
import { koMessages } from "../src/i18n.js";
import { computeVisibleTiles, makeTileKey } from "../src/tile-scheduler.js";
import { extractPageText } from "../src/worker/pdfium-text.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

describe("Batch 14 core: tiles, Korean i18n & matrix-scaled text size", () => {
  it("#601 includes rotation and full dimensions in tile keys", () => {
    const k0 = makeTileKey(0, 1, 2, 3, 0, 1788, 2529);
    const k180 = makeTileKey(0, 1, 2, 3, 180, 1788, 2529);
    const kDpr = makeTileKey(0, 1, 2, 3, 0, 3576, 5058);
    expect(k0).not.toBe(k180);
    expect(k0).not.toBe(kDpr);

    const tiles = computeVisibleTiles(
      0,
      1788,
      2529,
      { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
      3,
      { rotation: 180, overscan: 0 },
    );
    expect(tiles[0]?.key).toBe(makeTileKey(0, 0, 0, 3, 180, 1788, 2529));
  });

  it("#601 resizes canvas backing store on renderPageTiles and invalidates cache on rotation/form edit", async () => {
    const origImageData = globalThis.ImageData;
    globalThis.ImageData = class FakeImageData {
      constructor(
        public data: Uint8ClampedArray,
        public width: number,
        public height: number,
      ) {}
    } as unknown as typeof ImageData;

    try {
      const renderTile = vi.fn(async (req: { tileWidth: number; tileHeight: number }) => ({
        pixels: new Uint8ClampedArray(req.tileWidth * req.tileHeight * 4),
      }));
      const setFormFieldValue = vi.fn(async () => true);
      const adapter = new PdfWasmDocumentAdapter();
      Object.assign(adapter, {
        loaded: true,
        pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
        workerClient: { renderTile, setFormFieldValue },
      });
      const canvas = {
        width: 300,
        height: 150,
        style: { width: "", height: "" },
        getContext: () => ({ putImageData: vi.fn() }),
      } as unknown as HTMLCanvasElement;

      const count0 = await adapter.renderPageTiles(
        0,
        canvas,
        { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
        { scale: 3, rotation: 0, devicePixelRatio: 1, overscan: 0 },
      );
      expect(count0).toBeGreaterThan(0);
      expect(canvas.width).toBe(1785);
      expect(canvas.height).toBe(2526);
      const callsBefore = renderTile.mock.calls.length;

      // Rotating 180 degrees must not reuse 0-degree tiles
      await adapter.renderPageTiles(
        0,
        canvas,
        { scrollLeft: 0, scrollTop: 0, width: 512, height: 512 },
        { scale: 3, rotation: 180, devicePixelRatio: 1, overscan: 0 },
      );
      expect(renderTile.mock.calls.length).toBeGreaterThan(callsBefore);
      expect(adapter.tileCacheSize).toBeGreaterThan(0);

      // Updating a form field invalidates cached tiles
      await adapter.setFormFieldValue(0, 0, "updated");
      expect(adapter.tileCacheSize).toBe(0);
    } finally {
      globalThis.ImageData = origImageData;
    }
  });

  it("#603 provides Korean translations for tools hub, encryption, layers, attachments, diff & toolbar ARIA", () => {
    const ko = koMessages.ui;
    const keys = [
      "layersTitle",
      "noLayers",
      "showAll",
      "hideAll",
      "attachmentsTitle",
      "noAttachments",
      "download",
      "encryptTitle",
      "encryptSave",
      "encryptFormLabel",
      "userPasswordLabel",
      "ownerPasswordLabel",
      "allowPrint",
      "allowCopy",
      "allowModify",
      "allowAnnotate",
      "measurementNotConfigured",
      "diffNotConfigured",
      "diffSideBySide",
      "diffOverlay",
      "zoomIn",
      "zoomOut",
      "viewModeLabel",
      "documentToolbar",
    ] as const;
    for (const key of keys) {
      expect(ko[key]).toMatch(/[가-힣]/);
    }
  });

  it("#607 uses rendered glyph box height when fontSize is tiny due to text matrix scaling", () => {
    const buf = new ArrayBuffer(128);
    const f64 = new Float64Array(buf);
    const i32 = new Int32Array(buf);
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const pdfium = {
      HEAPF64: f64,
      HEAP32: i32,
      _malloc: () => 8,
      _free: () => {},
      _FPDFText_LoadPage: () => 1,
      _FPDFText_ClosePage: () => {},
      _FPDFText_CountChars: () => 1,
      _FPDFText_GetUnicode: () => "A".charCodeAt(0),
      _FPDFText_GetFontSize: () => 1, // `1 Tf` with 20x CTM
      _FPDFText_GetCharBox: () => {
        f64[1] = 50; // left
        f64[2] = 65; // right
        f64[3] = 100; // bottom
        f64[4] = 120; // top (height = 20pt)
        return 1;
      },
      _FPDF_GetPageSizeByIndexF: () => 1,
      _FPDF_PageToDevice: () => {},
      _FPDFPage_GetRotation: () => 0,
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    const content = extractPageText(pdfium, 1, 0, 600, 800);
    expect(content.spans[0]?.fontSize).toBeCloseTo(20, 1);
  });
});
