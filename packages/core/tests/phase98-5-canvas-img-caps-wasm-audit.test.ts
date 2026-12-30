import { afterEach, describe, expect, it, vi } from "vitest";
import {
  diffRgbaBuffersWithFallback,
  parseDxfEntitiesWithFallback,
} from "../src/adapters/binary-wasm-helpers.js";
import {
  checkImageHeaderBeforeDecode,
  clampDocumentPageSize,
  MAX_DOCUMENT_PAGE_SIZE_PT,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE_PX,
  resolveCanvasRenderSize,
} from "../src/adapters/canvas-limits.js";
import { DocxDocumentAdapter } from "../src/adapters/docx/docx-adapter.js";
import { renderDocxPageToCanvas } from "../src/adapters/docx/docx-renderer.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { HwpWasmDocumentAdapter } from "../src/adapters/hwp-adapter.js";
import { ImageDocumentAdapter } from "../src/adapters/image-adapter.js";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import { OfficeBitmapCache } from "../src/adapters/office-bitmap-cache.js";
import { decodeOfficeImagesBatch } from "../src/adapters/office-image-bitmap.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { renderPptxSlideToCanvas } from "../src/adapters/pptx/pptx-renderer.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import {
  computeXlsxGridLayout,
  renderXlsxSheetToCanvas,
} from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import {
  type BinaryWasmExports,
  DEFAULT_BINARY_WASM_THRESHOLD_BYTES,
  runBinaryWithWasmFallback,
  setBinaryWasmModule,
} from "../src/worker/binary-wasm-bridge.js";
import type { BinaryWasmExtraExports } from "../src/worker/binary-wasm-extra.js";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  type OoxmlWasmExports,
  runOoxmlWithWasmFallback,
  setOfficeWasmModule,
} from "../src/worker/office-wasm-bridge.js";
import { officeFrame, xlsxFrame } from "./helpers/wasm-frames.js";

const encoder = new TextEncoder();

function makeMockCanvas() {
  const texts: string[] = [];
  const drawnImages: unknown[] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    ellipse: vi.fn(),
    closePath: vi.fn(),
    setLineDash: vi.fn(),
    measureText: (s: string) => ({ width: s.length * 6 }),
    drawImage: vi.fn((img: unknown) => drawnImages.push(img)),
    fillText: vi.fn((text: string) => texts.push(text)),
  };
  const canvas = {
    width: 0,
    height: 0,
    style: { width: "", height: "" },
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, ctx, texts, drawnImages };
}

function makePngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(b.buffer);
  dv.setUint32(8, 13, false);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  return b;
}

function makeGifHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(10);
  b.set(encoder.encode("GIF89a"), 0);
  const dv = new DataView(b.buffer);
  dv.setUint16(6, width, true);
  dv.setUint16(8, height, true);
  return b;
}

function makeBmpHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(26);
  b[0] = 0x42;
  b[1] = 0x4d;
  const dv = new DataView(b.buffer);
  dv.setInt32(14, 40, true);
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true);
  return b;
}

function makeJpegHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(11);
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x07, 0x08], 0);
  const dv = new DataView(b.buffer);
  dv.setUint16(7, height, false);
  dv.setUint16(9, width, false);
  return b;
}

function makeWebpHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(30);
  b.set(encoder.encode("RIFF"), 0);
  b.set(encoder.encode("WEBP"), 8);
  b.set(encoder.encode("VP8X"), 12);
  const w = width - 1;
  const h = height - 1;
  b[24] = w & 0xff;
  b[25] = (w >> 8) & 0xff;
  b[26] = (w >> 16) & 0xff;
  b[27] = h & 0xff;
  b[28] = (h >> 8) & 0xff;
  b[29] = (h >> 16) & 0xff;
  return b;
}

function svgBytes(tag: string, width = 10, height = 10): Uint8Array {
  return encoder.encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text>${tag}</text></svg>`,
  );
}

function rels(entries: Array<{ id: string; target: string; type: string }>): string {
  const body = entries
    .map(
      (e) =>
        `<Relationship Id="${e.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${e.type}" Target="${e.target}"/>`,
    )
    .join("");
  return `<Relationships>${body}</Relationships>`;
}

function createFakeWasmHeap() {
  let heap = new Uint8Array(4 * 1024 * 1024);
  let cursor = 64;
  const strings = new Map<number, string>();
  const alloc = (len: number) => {
    const ptr = cursor;
    cursor += Math.max(16, (len + 15) & ~15);
    if (cursor > heap.byteLength) {
      const next = new Uint8Array(cursor * 2);
      next.set(heap);
      heap = next;
    }
    return ptr;
  };
  const writeStr = (text: string) => {
    const encoded = encoder.encode(`${text}\0`);
    const ptr = alloc(encoded.byteLength);
    heap.set(encoded, ptr);
    strings.set(ptr, text);
    return ptr;
  };
  const readStr = (ptr: number) => {
    const cached = strings.get(ptr);
    if (cached !== undefined) return cached;
    let end = ptr;
    while (end < heap.length && heap[end] !== 0) end++;
    return new TextDecoder().decode(heap.subarray(ptr, end));
  };
  return {
    // biome-ignore lint/style/useNamingConvention: Emscripten heap export
    get HEAPU8() {
      return heap;
    },
    _malloc: alloc,
    _free: () => {},
    // biome-ignore lint/style/useNamingConvention: Emscripten runtime export
    UTF8ToString: readStr,
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_string: (ptr: number) => {
      strings.delete(ptr);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_bytes: () => {},
    writeStr,
    readStr,
  };
}

function assertAspectWithin(
  actualW: number,
  actualH: number,
  expectedW: number,
  expectedH: number,
) {
  const actualRatio = actualW / actualH;
  const expectedRatio = expectedW / expectedH;
  const relErr = Math.abs(actualRatio - expectedRatio) / expectedRatio;
  expect(relErr).toBeLessThan(0.01);
}

afterEach(() => {
  vi.unstubAllGlobals();
  setOfficeWasmModule(null);
  setBinaryWasmModule(null);
});

describe("Phase 98-5 #1288: shared canvas limits across non-PDF formats", () => {
  it("clamps high zoom + high DPR identically and preserves aspect ratio on rotation", () => {
    const portrait = resolveCanvasRenderSize(595, 842, 40, 3, 0, "DOCX");
    expect(portrait.clamped).toBe(true);
    expect(portrait.pixelWidth).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(portrait.pixelHeight).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(portrait.pixelWidth * portrait.pixelHeight).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
    assertAspectWithin(portrait.pixelWidth, portrait.pixelHeight, 595, 842);
    expect(portrait.warning).toContain("DOCX");

    const rotated = resolveCanvasRenderSize(595, 842, 40, 3, 90, "DOCX");
    expect(rotated.pixelWidth).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(rotated.pixelHeight).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(rotated.pixelWidth * rotated.pixelHeight).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
    assertAspectWithin(rotated.pixelWidth, rotated.pixelHeight, 842, 595);
  });

  it("clamps declared oversized or invalid document page sizes with warning", () => {
    const huge = clampDocumentPageSize(28_800, 14_400, "PPTX");
    expect(huge.clamped).toBe(true);
    expect(huge.width).toBe(MAX_DOCUMENT_PAGE_SIZE_PT);
    expect(huge.height).toBe(MAX_DOCUMENT_PAGE_SIZE_PT / 2);
    expect(huge.warning).toContain("PPTX");

    const invalid = clampDocumentPageSize(0, Number.NaN, "HWP");
    expect(invalid.clamped).toBe(true);
    expect(invalid.width).toBeGreaterThan(0);
    expect(invalid.height).toBeGreaterThan(0);
    expect(invalid.warning).toContain("HWP");
  });

  it("checks PNG, JPEG, WebP, GIF, BMP, and SVG dimensions BEFORE createImageBitmap", async () => {
    const oversizedCases = [
      { name: "PNG side", bytes: makePngHeader(9000, 100) },
      { name: "PNG pixels", bytes: makePngHeader(5000, 5000) },
      { name: "JPEG side", bytes: makeJpegHeader(8500, 200) },
      { name: "WebP side", bytes: makeWebpHeader(9000, 300) },
      { name: "GIF side", bytes: makeGifHeader(10000, 100) },
      { name: "BMP side", bytes: makeBmpHeader(10000, -100) },
      { name: "SVG pixels", bytes: svgBytes("huge", 5000, 5000) },
    ];
    for (const c of oversizedCases) {
      const res = checkImageHeaderBeforeDecode(c.bytes);
      expect(res.ok, c.name).toBe(false);
      if (!res.ok) expect(res.oversized, c.name).toBe(true);
    }

    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);
    const adapter = new ImageDocumentAdapter();
    await expect(
      adapter.load(
        { bytes: makePngHeader(9000, 100), fileName: "huge.png", mimeType: "image/png" },
        {},
      ),
    ).rejects.toMatchObject({ code: "RENDER_FAILED" });
    expect(decode).not.toHaveBeenCalled();
  });

  it("applies the shared cap across DOCX, PPTX, HWP, Image, Office, and XLSX adapters", async () => {
    const bmp = { width: 1000, height: 500, close: vi.fn() };
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => bmp),
    );

    // Image adapter
    const imgAdapter = new ImageDocumentAdapter();
    const imgInfo = await imgAdapter.load(
      { bytes: makePngHeader(1000, 500), fileName: "wide.png", mimeType: "image/png" },
      {},
    );
    const imgCanvas = makeMockCanvas();
    await imgAdapter.renderPage(0, imgCanvas.canvas, { scale: 20, devicePixelRatio: 2 });
    expect(imgCanvas.canvas.width).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(imgCanvas.canvas.height).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(imgCanvas.canvas.width * imgCanvas.canvas.height).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
    assertAspectWithin(imgCanvas.canvas.width, imgCanvas.canvas.height, 1000, 500);
    expect(imgInfo.warnings?.some((w) => w.includes("clamped"))).toBe(true);
    imgAdapter.dispose();

    // DOCX adapter with oversized page setup (> 14,400pt)
    const docxBytes = buildStoredZip([
      {
        name: "word/document.xml",
        data: encoder.encode(
          `<w:document><w:body><w:p><w:r><w:t>Big</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="500000" w:h="400000"/></w:sectPr></w:body></w:document>`,
        ),
      },
    ]);
    const docx = new DocxDocumentAdapter();
    const docxInfo = await docx.load(
      { bytes: docxBytes, fileName: "big.docx", mimeType: "application/zip" },
      {},
    );
    expect(docxInfo.pages[0]?.width).toBeLessThanOrEqual(MAX_DOCUMENT_PAGE_SIZE_PT);
    expect(docxInfo.warnings?.some((w) => w.includes("DOCX page size"))).toBe(true);
    const docxCanvas = makeMockCanvas();
    await docx.renderPage(0, docxCanvas.canvas, { scale: 4, devicePixelRatio: 3 });
    expect(docxCanvas.canvas.width).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(docxCanvas.canvas.height).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(docxCanvas.canvas.width * docxCanvas.canvas.height).toBeLessThanOrEqual(
      MAX_RENDER_PIXELS,
    );
    docx.dispose();

    // PPTX adapter with oversized slide size
    const pptxBytes = buildStoredZip([
      {
        name: "ppt/presentation.xml",
        data: encoder.encode(
          `<p:presentation><p:sldSz cx="250000000" cy="125000000"/><p:sldIdLst><p:sldId id="1" r:id="r1"/></p:sldIdLst></p:presentation>`,
        ),
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: encoder.encode(rels([{ id: "r1", target: "slides/slide1.xml", type: "slide" }])),
      },
      {
        name: "ppt/slides/slide1.xml",
        data: encoder.encode(`<p:sld><p:cSld><p:spTree/></p:cSld></p:sld>`),
      },
    ]);
    const pptx = new PptxDocumentAdapter();
    const pptxInfo = await pptx.load(
      { bytes: pptxBytes, fileName: "big.pptx", mimeType: "application/zip" },
      {},
    );
    expect(pptxInfo.pages[0]?.width).toBeLessThanOrEqual(MAX_DOCUMENT_PAGE_SIZE_PT);
    expect(pptxInfo.warnings?.some((w) => w.includes("PPTX page size"))).toBe(true);
    const pptxCanvas = makeMockCanvas();
    await pptx.renderPage(0, pptxCanvas.canvas, { scale: 4, devicePixelRatio: 3 });
    expect(pptxCanvas.canvas.width * pptxCanvas.canvas.height).toBeLessThanOrEqual(
      MAX_RENDER_PIXELS,
    );
    pptx.dispose();

    // HWP adapter with mocked worker returning oversized page size
    const origImage = globalThis.Image;
    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", MockImage);
    const hwp = new HwpWasmDocumentAdapter({
      init: async () => "mock",
      open: async () => ({
        title: "oversized.hwp",
        mimeType: "application/x-hwp",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 30_000, height: 15_000, rotation: 0 }],
        outline: [],
      }),
      renderPageSvg: async () =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"/>`,
      getPageText: async () => ({
        pageIndex: 0,
        pageWidth: 100,
        pageHeight: 50,
        fullText: "",
        spans: [],
      }),
      search: async () => ({ query: "", totalMatches: 0, matches: [] }),
      dispose: () => {},
    });
    const hwpInfo = await hwp.load(
      {
        bytes: new Uint8Array([0xd0, 0xcf]),
        fileName: "oversized.hwp",
        mimeType: "application/x-hwp",
      },
      {},
    );
    expect(hwpInfo.pages[0]?.width).toBe(MAX_DOCUMENT_PAGE_SIZE_PT);
    expect(hwpInfo.pages[0]?.height).toBe(MAX_DOCUMENT_PAGE_SIZE_PT / 2);
    expect(hwpInfo.warnings?.some((w) => w.includes("HWP page size"))).toBe(true);
    const hwpCanvas = makeMockCanvas();
    await hwp.renderPage(0, hwpCanvas.canvas, { scale: 4, devicePixelRatio: 2 });
    expect(hwpCanvas.canvas.width).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(hwpCanvas.canvas.width * hwpCanvas.canvas.height).toBeLessThanOrEqual(MAX_RENDER_PIXELS);
    hwp.dispose();
    vi.stubGlobal("Image", origImage);

    // Office lightweight adapter
    const office = new OfficeDocumentAdapter();
    await office.load({ bytes: docxBytes, fileName: "big.docx", mimeType: "application/zip" }, {});
    const officeCanvas = makeMockCanvas();
    await office.renderPage(0, officeCanvas.canvas, { scale: 25, devicePixelRatio: 2 });
    expect(officeCanvas.canvas.width).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(officeCanvas.canvas.height).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(officeCanvas.canvas.width * officeCanvas.canvas.height).toBeLessThanOrEqual(
      MAX_RENDER_PIXELS,
    );
    office.dispose();

    // XLSX renderer
    const sheet: XlsxSheet = {
      name: "Sheet1",
      rows: 10,
      cols: 10,
      cells: new Map(),
      merges: [],
      colWidths: new Map(),
    };
    const layout = computeXlsxGridLayout(sheet);
    const xlsxCanvas = makeMockCanvas();
    await renderXlsxSheetToCanvas(sheet, layout, xlsxCanvas.canvas, {
      scale: 30,
      devicePixelRatio: 2,
    });
    expect(xlsxCanvas.canvas.width).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(xlsxCanvas.canvas.height).toBeLessThanOrEqual(MAX_RENDER_SIDE_PX);
    expect(xlsxCanvas.canvas.width * xlsxCanvas.canvas.height).toBeLessThanOrEqual(
      MAX_RENDER_PIXELS,
    );
  });
});

describe("Phase 98-5 #1611: Office image total memory LRU cap, dedup, and concurrency", () => {
  it("evicts least-recently-used images first and tracks total pixels", async () => {
    const bitmaps: Array<{ width: number; height: number; close: ReturnType<typeof vi.fn> }> = [];
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        const b = { width: 10, height: 10, close: vi.fn() };
        bitmaps.push(b);
        return b;
      }),
    );

    const cache = new OfficeBitmapCache({ maxTotalPixels: 200, maxConcurrentDecodes: 2 });
    const media = new Map<string, Uint8Array>([
      ["media/a.svg", svgBytes("a")],
      ["media/b.svg", svgBytes("b")],
      ["media/c.svg", svgBytes("c")],
    ]);

    await decodeOfficeImagesBatch(["media/a.svg"], (p) => media.get(p), cache);
    await decodeOfficeImagesBatch(["media/b.svg"], (p) => media.get(p), cache);
    // Touch A so B becomes least-recently-used
    await decodeOfficeImagesBatch(["media/a.svg"], (p) => media.get(p), cache);
    await decodeOfficeImagesBatch(["media/c.svg"], (p) => media.get(p), cache);

    expect(bitmaps[1]?.close).toHaveBeenCalledTimes(1); // B evicted
    expect(bitmaps[0]?.close).not.toHaveBeenCalled(); // A kept
    expect(bitmaps[2]?.close).not.toHaveBeenCalled(); // C kept
    expect(cache.getStats().totalPixels).toBe(200);
    expect(cache.getStats().evictions).toBe(1);
    expect(cache.getStats().cacheHits).toBe(1);

    cache.dispose();
    expect(bitmaps[0]?.close).toHaveBeenCalledTimes(1);
    expect(bitmaps[2]?.close).toHaveBeenCalledTimes(1);
  });

  it("deduplicates repeated paths & identical bytes and bounds concurrency on DOCX/PPTX/XLSX", async () => {
    let active = 0;
    let peak = 0;
    const closeSpy = vi.fn();
    const decode = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return { width: 10, height: 10, close: closeSpy };
    });
    vi.stubGlobal("createImageBitmap", decode);

    const sharedBytes = svgBytes("shared");
    const media = new Map<string, Uint8Array>();
    const paths: string[] = [];
    for (let i = 0; i < 6; i++) {
      const p = `media/u${i}.svg`;
      media.set(p, svgBytes(`unique-${i}`));
      paths.push(p);
    }
    media.set("media/dup-a.svg", sharedBytes);
    media.set("media/dup-b.svg", new Uint8Array(sharedBytes)); // identical bytes, distinct path
    paths.push("media/dup-a.svg", "media/dup-a.svg", "media/dup-b.svg");

    const cache = new OfficeBitmapCache({ maxTotalPixels: 500, maxConcurrentDecodes: 2 });
    const warnings: string[] = [];
    const docxPage = {
      pageIndex: 0,
      width: 595,
      height: 842,
      lines: [],
      paraBoxes: [],
      cells: [],
      shapes: [],
      images: paths.map((mediaPath, i) => ({
        mediaPath,
        x: 10 + i * 20,
        y: 20,
        width: 18,
        height: 18,
      })),
      spans: [],
      links: [],
      fullText: "",
    };
    const docCanvas = makeMockCanvas();
    await renderDocxPageToCanvas(
      docxPage,
      {
        title: "t",
        blocks: [],
        media,
        comments: [],
        pageSetup: {
          width: 595,
          height: 842,
          marginTop: 36,
          marginBottom: 36,
          marginLeft: 36,
          marginRight: 36,
        },
        headerText: "",
        footerText: "",
        headers: undefined,
        footers: undefined,
      } as never,
      1,
      docCanvas.canvas,
      { scale: 1, devicePixelRatio: 1 },
      cache,
      undefined,
      (w) => warnings.push(w),
    );

    // 7 unique contents (u0..u5 + shared), NOT 9!
    expect(decode).toHaveBeenCalledTimes(7);
    expect(peak).toBeLessThanOrEqual(2);
    expect(cache.getStats().dedupHits).toBe(2);
    // Only 5 images fit in 500px budget -> 2 rejected with warning & placeholder
    expect(cache.getStats().capRejections).toBe(2);
    expect(
      warnings.some(
        (w) => w.includes("office image cache".toLowerCase()) || w.includes("Office image cache"),
      ),
    ).toBe(true);
    expect(docCanvas.texts.some((t) => t.includes("memory limit"))).toBe(true);

    // PPTX reuses dedup + concurrency + placeholder
    const pptxCache = new OfficeBitmapCache({ maxTotalPixels: 200, maxConcurrentDecodes: 2 });
    const pptxWarnings: string[] = [];
    const pptxCanvas = makeMockCanvas();
    await renderPptxSlideToCanvas(
      {
        slideIndex: 0,
        title: "s",
        backgroundColor: "#ffffff",
        textBoxes: [],
        tables: [],
        images: ["media/u0.svg", "media/dup-a.svg", "media/dup-b.svg", "media/u1.svg"].map(
          (mediaPath, i) => ({ x: 10 + i * 30, y: 10, width: 24, height: 24, mediaPath }),
        ),
      },
      { title: "p", slideWidthPt: 720, slideHeightPt: 405, slides: [], media },
      pptxCanvas.canvas,
      { scale: 1, devicePixelRatio: 1 },
      pptxCache,
      undefined,
      (w) => pptxWarnings.push(w),
    );
    expect(pptxCache.getStats().uniqueDecodes).toBe(3); // dup-a + dup-b decoded once
    expect(pptxCache.getStats().capRejections).toBe(1);
    expect(pptxCanvas.texts.some((t) => t.includes("memory limit"))).toBe(true);
    expect(pptxWarnings.length).toBeGreaterThan(0);

    // XLSX reuses dedup + concurrency + placeholder
    const xlsxCache = new OfficeBitmapCache({ maxTotalPixels: 200, maxConcurrentDecodes: 2 });
    const xlsxWarnings: string[] = [];
    const xlsxCanvas = makeMockCanvas();
    const xlsxSheet: XlsxSheet = {
      name: "Imgs",
      rows: 5,
      cols: 5,
      cells: new Map(),
      merges: [],
      colWidths: new Map(),
      images: ["media/u0.svg", "media/dup-a.svg", "media/dup-b.svg", "media/u2.svg"].map(
        (mediaPath, i) => ({
          mediaPath,
          fromCol: i,
          fromRow: 0,
          toCol: i,
          toRow: 1,
          widthPx: 30,
          heightPx: 30,
        }),
      ),
    };
    await renderXlsxSheetToCanvas(
      xlsxSheet,
      computeXlsxGridLayout(xlsxSheet),
      xlsxCanvas.canvas,
      { scale: 1, devicePixelRatio: 1 },
      undefined,
      media,
      xlsxCache,
      (w) => xlsxWarnings.push(w),
    );
    expect(xlsxCache.getStats().uniqueDecodes).toBe(3);
    expect(xlsxCache.getStats().capRejections).toBe(1);
    expect(xlsxCanvas.texts.some((t) => t.includes("memory limit"))).toBe(true);
    expect(xlsxWarnings.length).toBeGreaterThan(0);

    cache.dispose();
    pptxCache.dispose();
    xlsxCache.dispose();
  });
});

describe("Phase 98-5 #1160: WASM bridge active path verification", () => {
  it("routes DOCX, PPTX, and XLSX opens to WASM when registered and TS fallback when null", async () => {
    const pad = "x".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES + 128);
    const docxXml = `<w:document><w:body><w:p><w:r><w:t>${pad}</w:t></w:r></w:p></w:body></w:document>`;
    const pptxXml = `<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${pad}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const sheetXml = `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${pad}</t></is></c></row></sheetData></worksheet>`;

    const docxBytes = buildStoredZip([
      { name: "word/document.xml", data: encoder.encode(docxXml) },
    ]);
    const pptxBytes = buildStoredZip([
      {
        name: "ppt/presentation.xml",
        data: encoder.encode(
          `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="1" r:id="r1"/></p:sldIdLst></p:presentation>`,
        ),
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: encoder.encode(rels([{ id: "r1", target: "slides/slide1.xml", type: "slide" }])),
      },
      { name: "ppt/slides/slide1.xml", data: encoder.encode(pptxXml) },
    ]);
    const xlsxBytes = buildStoredZip([
      {
        name: "xl/workbook.xml",
        data: encoder.encode(
          `<workbook><sheets><sheet name="Data" sheetId="1" r:id="r1"/></sheets></workbook>`,
        ),
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: encoder.encode(
          rels([{ id: "r1", target: "worksheets/sheet1.xml", type: "worksheet" }]),
        ),
      },
      { name: "xl/worksheets/sheet1.xml", data: encoder.encode(sheetXml) },
    ]);

    const heap = createFakeWasmHeap();
    const docxSpy = vi.fn(() =>
      heap.writeStr(JSON.stringify({ title: "wasm", blocks: [], truncated: false })),
    );
    const pptxSpy = vi.fn((slideIndex: number) =>
      heap.writeStr(JSON.stringify({ slideIndex, textBoxes: [], tables: [], images: [] })),
    );
    const xlsxSpy = vi.fn(() =>
      heap.writeStr(
        JSON.stringify({
          rows: 1,
          cols: 1,
          cells: [{ row: 0, col: 0, ref: "A1", value: "wasm-ok", rawType: "inlineStr" }],
          merges: [],
          truncatedCells: false,
          omittedCellCount: 0,
        }),
      ),
    );
    const writeFrame = (frame: Uint8Array, lengthPtr: number) => {
      const ptr = heap._malloc(frame.length);
      heap.HEAPU8.set(frame, ptr);
      new DataView(heap.HEAPU8.buffer).setUint32(lengthPtr, frame.length, true);
      return ptr;
    };
    const mod: OoxmlWasmExports = {
      ...heap,
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_parse_docx_archive_bin: (_bp, _bl, _name, _opts, lengthPtr) => {
        docxSpy();
        return writeFrame(
          officeFrame("VDW1", {
            ok: true,
            document: {
              title: "a.docx",
              addParagraphSpacing: false,
              pageSetup: {
                widthPt: 595,
                heightPt: 842,
                marginTop: 54,
                marginRight: 54,
                marginBottom: 54,
                marginLeft: 54,
                headers: { defaultText: "" },
                footers: { defaultText: "" },
              },
              blocks: [],
              headerText: "",
              footerText: "",
              headers: { defaultText: "" },
              footers: { defaultText: "" },
              comments: [],
              parserPath: "wasm",
            },
          }),
          lengthPtr,
        );
      },
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_parse_pptx_archive_bin: (_bp, _bl, _name, _opts, lengthPtr) => {
        pptxSpy(0);
        return writeFrame(
          officeFrame("VPW1", {
            ok: true,
            presentation: {
              title: "a",
              slideWidthPt: 720,
              slideHeightPt: 405,
              slides: [],
              parserPath: "wasm",
            },
          }),
          lengthPtr,
        );
      },
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_parse_xlsx_workbook_bin: (_bp, _bl, _name, _opts, lengthPtr) => {
        xlsxSpy();
        return writeFrame(
          xlsxFrame(
            {
              ok: true,
              title: "a",
              hiddenSummary: { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 },
              styles: [],
              runsTable: [],
              sheets: [
                {
                  name: "S1",
                  rows: 1,
                  cols: 1,
                  merges: [],
                  colWidths: {},
                  printSettings: {},
                  visibleCellCount: 1,
                  hiddenCellCount: 0,
                },
              ],
            },
            ["wasm-ok"],
          ),
          lengthPtr,
        );
      },
    };

    // Unregistered -> mock spy is not called (Node worker uses real bundled WASM when available)
    setOfficeWasmModule(null);
    const docxTs = new DocxDocumentAdapter();
    await docxTs.load({ bytes: docxBytes, fileName: "a.docx", mimeType: "application/zip" }, {});
    expect(docxSpy).not.toHaveBeenCalled();
    docxTs.dispose();

    // Registered -> active WASM execution across all 3 Office formats
    setOfficeWasmModule(mod);
    const docxW = new DocxDocumentAdapter();
    await docxW.load({ bytes: docxBytes, fileName: "a.docx", mimeType: "application/zip" }, {});
    expect(docxSpy).toHaveBeenCalledTimes(1);
    docxW.dispose();

    const pptxW = new PptxDocumentAdapter();
    await pptxW.load({ bytes: pptxBytes, fileName: "a.pptx", mimeType: "application/zip" }, {});
    expect(pptxSpy).toHaveBeenCalledTimes(1);
    pptxW.dispose();

    const xlsxW = new XlsxDocumentAdapter();
    await xlsxW.load({ bytes: xlsxBytes, fileName: "a.xlsx", mimeType: "application/zip" }, {});
    expect(xlsxSpy).toHaveBeenCalledTimes(1);
    expect((await xlsxW.getPageText(0)).fullText).toContain("wasm-ok");
    xlsxW.dispose();
  });

  it("distinguishes active Office-Worker binary ops from unregistered main-thread fallbacks", () => {
    const width = 100;
    const height = Math.ceil((DEFAULT_BINARY_WASM_THRESHOLD_BYTES + 1) / (width * 4));
    const totalPixels = width * height;
    const big = new Uint8Array(totalPixels * 4);
    const heap = createFakeWasmHeap();
    const diffHmSpy = vi.fn(
      (
        _bp: number,
        _ap: number,
        len: number,
        _w: number,
        _h: number,
        _t: number,
        outChangedPtr: number,
        outLenPtr: number,
      ) => {
        const outPtr = heap._malloc(len);
        const dv = new DataView(heap.HEAPU8.buffer);
        dv.setUint32(outChangedPtr, 5, true);
        dv.setUint32(outLenPtr, len, true);
        return outPtr;
      },
    );
    const binaryMod: BinaryWasmExtraExports = {
      ...heap,
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_diff_rgba_heatmap: diffHmSpy,
    };

    // Unregistered (main-thread default) -> TS fallback
    setBinaryWasmModule(null);
    const tsDxf = parseDxfEntitiesWithFallback("0\nLINE\n", () => [
      { kind: "line", x1: 0, y1: 0, x2: 1, y2: 1 },
    ]);
    expect(tsDxf).toHaveLength(1);
    expect(
      runOoxmlWithWasmFallback(
        "x".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES),
        () => "w",
        () => "ts",
      ).source,
    ).toBe("ts-fallback");
    expect(
      runBinaryWithWasmFallback(
        big.byteLength,
        () => "w",
        () => "ts",
      ).source,
    ).toBe("ts-fallback");

    // Registered -> diffRgbaHeatmapWithWasm runs in Office Worker path
    setBinaryWasmModule(binaryMod as BinaryWasmExports);
    const res = diffRgbaBuffersWithFallback(big, big, width, height, 16, () => ({
      width,
      height,
      changedPixels: 0,
      totalPixels,
      changeRatio: 0,
      heatmap: new Uint8ClampedArray(big.byteLength),
    }));
    expect(diffHmSpy).toHaveBeenCalledTimes(1);
    expect(res.changedPixels).toBe(5);
    expect(
      runBinaryWithWasmFallback(
        big.byteLength,
        () => "w",
        () => "ts",
      ).source,
    ).toBe("wasm");
  });
});
