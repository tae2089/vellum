import { describe, expect, it, vi } from "vitest";
import { computeVisibleTiles, TileLruCache } from "../src/tile-scheduler.js";
import { renderPdfPageTile } from "../src/worker/pdfium-tile.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

function makeMockPdfium(heapSize = 64 * 64 * 4) {
  const heap = new Uint8Array(heapSize);
  const calls: Record<string, unknown[]> = {
    malloc: [],
    free: [],
    render: [],
    destroy: [],
    closePage: [],
  };
  // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
  const pdfium = {
    HEAPU8: heap,
    _FPDF_LoadPage: vi.fn(() => 101),
    _FPDF_ClosePage: vi.fn((p: number) => calls.closePage?.push(p)),
    _malloc: vi.fn((size: number) => {
      calls.malloc?.push(size);
      return 16;
    }),
    _free: vi.fn((ptr: number) => calls.free?.push(ptr)),
    _FPDFBitmap_CreateEx: vi.fn(() => 202),
    _FPDFBitmap_FillRect: vi.fn(),
    _FPDFBitmap_Destroy: vi.fn((b: number) => calls.destroy?.push(b)),
    _FPDF_RenderPageBitmap: vi.fn((...args: unknown[]) => {
      calls.render?.push(args);
      // Write a BGRA pixel (B=10, G=20, R=30, A=255) at ptr=16
      heap[16] = 10;
      heap[17] = 20;
      heap[18] = 30;
      heap[19] = 255;
    }),
  } as unknown as PdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
  return { pdfium, calls };
}

describe("pdfium-tile", () => {
  it("allocates only tile-sized bitmap, shifts PDFium origin by (-tileX, -tileY), and swizzles BGRA to RGBA", () => {
    const { pdfium, calls } = makeMockPdfium();
    const result = renderPdfPageTile(pdfium, 1, {
      pageIndex: 0,
      fullWidth: 4000,
      fullHeight: 6000,
      tileX: 512,
      tileY: 1024,
      tileWidth: 16,
      tileHeight: 16,
      rotation: 90,
    });

    expect(calls.malloc).toEqual([16 * 16 * 4]);
    expect(calls.render?.[0]).toEqual([202, 101, -512, -1024, 4000, 6000, 1, 3]);
    expect(result.width).toBe(16);
    expect(result.height).toBe(16);
    const rgba = new Uint8ClampedArray(result.pixels);
    expect([rgba[0], rgba[1], rgba[2], rgba[3]]).toEqual([30, 20, 10, 255]);
    expect(calls.destroy).toEqual([202]);
    expect(calls.free).toEqual([16]);
    expect(calls.closePage).toEqual([101]);
  });

  it("rejects oversized tile dimensions before calling PDFium", () => {
    const { pdfium } = makeMockPdfium();
    expect(() =>
      renderPdfPageTile(pdfium, 1, {
        pageIndex: 0,
        fullWidth: 16_000,
        fullHeight: 16_000,
        tileX: 0,
        tileY: 0,
        tileWidth: 16_000,
        tileHeight: 16_000,
        rotation: 0,
      }),
    ).toThrow(/exceed safety limits/);
  });

  it("computes non-overlapping clipped tile boundaries and enforces LRU eviction", () => {
    const tiles = computeVisibleTiles(
      0,
      1200,
      1200,
      { scrollLeft: 0, scrollTop: 0, width: 1200, height: 1200 },
      3,
      { tileSize: 512, overscan: 0 },
    );
    expect(tiles).toHaveLength(9);
    const rightEdge = tiles.find((t) => t.col === 2 && t.row === 0);
    expect(rightEdge?.x).toBe(1024);
    expect(rightEdge?.width).toBe(176);

    const evicted: string[] = [];
    const cache = new TileLruCache<number>(2, (k) => evicted.push(k));
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);
    expect(evicted).toEqual(["b"]);
    expect(cache.size).toBe(2);
  });
});
