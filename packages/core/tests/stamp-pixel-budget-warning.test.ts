import { afterEach, describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { VellumError } from "../src/errors.js";
import type { PageInfo } from "../src/types.js";
import { bakeAnnotationsAndSaveWithReport } from "../src/worker/pdfium-annot-export.js";
import type { VisualAnnotPdfiumModule } from "../src/worker/pdfium-annot-visuals.js";
import { appendFlattenedStamp } from "../src/worker/pdfium-stamp.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";
import {
  deduplicateSavedPdfImages,
  getLastSaveImageFallbackWarning,
  MAX_STAMP_IMAGE_PIXELS,
  MAX_TOTAL_STAMP_IMAGE_PIXELS,
  prepareAnnotationImagesWithBudget,
  setLastSaveImageFallbackWarning,
} from "../src/worker/stamp-image-budget.js";
import {
  decodeImageDataUrlPayload,
  parseRasterImageHeader,
} from "../src/worker/stamp-image-header.js";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

function makePngHeaderBytes(width: number, height: number, extra = 0): Uint8Array {
  const bytes = new Uint8Array(24 + extra);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function makeJpegHeaderBytes(width: number, height: number, marker = 0xc0): Uint8Array {
  const bytes = new Uint8Array(19);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x02, 0xff, marker, 0x00, 0x0b, 0x08], 0);
  const view = new DataView(bytes.buffer);
  view.setUint16(11, height, false);
  view.setUint16(13, width, false);
  return bytes;
}

function makeWebpVp8xBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const w = width - 1;
  const h = height - 1;
  bytes[24] = w & 0xff;
  bytes[25] = (w >> 8) & 0xff;
  bytes[26] = (w >> 16) & 0xff;
  bytes[27] = h & 0xff;
  bytes[28] = (h >> 8) & 0xff;
  bytes[29] = (h >> 16) & 0xff;
  return bytes;
}

function makeWebpVp8Bytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x20], 12); // VP8
  bytes.set([0x9d, 0x01, 0x2a], 23);
  const view = new DataView(bytes.buffer);
  view.setUint16(26, width & 0x3fff, true);
  view.setUint16(28, height & 0x3fff, true);
  return bytes;
}

function makeWebpVp8lBytes(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(25);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
  bytes[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  new DataView(bytes.buffer).setUint32(21, bits >>> 0, true);
  return bytes;
}

function pngDataUrl(width: number, height: number, extra = 0): string {
  return `data:image/png;base64,${toBase64(makePngHeaderBytes(width, height, extra))}`;
}

function makeAnnot(
  id: string,
  pageIndex: number,
  type: "signature" | "stamp",
  imageDataUrl: string | null,
): Annotation {
  return {
    id,
    pageIndex,
    rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
    color: { r: 10, g: 20, b: 30, a: 255 },
    author: "Test Signer",
    createdAt: null,
    kind: type === "signature" ? { type, imageDataUrl } : { type, label: "APPROVED", imageDataUrl },
  };
}

function stubDecoderEnv(options?: {
  onDecode?: () => Promise<void>;
  failDecode?: boolean;
  failContext?: boolean;
  width?: number;
  height?: number;
}) {
  const closed: number[] = [];
  const canvases: Array<{ width: number; height: number; cleared: boolean }> = [];
  let active = 0;
  let maxConcurrent = 0;
  let nextBitmapId = 1;

  const createImageBitmapMock = vi.fn(async () => {
    active++;
    maxConcurrent = Math.max(maxConcurrent, active);
    try {
      if (options?.onDecode) await options.onDecode();
      if (options?.failDecode) throw new Error("corrupt bitmap");
      const id = nextBitmapId++;
      return {
        width: options?.width ?? 2,
        height: options?.height ?? 2,
        close: () => {
          closed.push(id);
        },
      };
    } finally {
      active--;
    }
  });

  class FakeOffscreenCanvas {
    width: number;
    height: number;
    cleared = false;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
      canvases.push(this);
    }
    getContext() {
      if (options?.failContext) return null;
      return {
        drawImage: () => {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4).fill(128),
        }),
        clearRect: () => {
          this.cleared = true;
        },
      };
    }
  }

  vi.stubGlobal("createImageBitmap", createImageBitmapMock);
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  return {
    createImageBitmapMock,
    closed,
    canvases,
    getMaxConcurrent: () => maxConcurrent,
  };
}

function createMinimalSavePdfium(options?: { failSetBitmap?: boolean }) {
  const heap = new Uint8Array(32768);
  let nextPtr = 256;
  let writerFn: ((writer: number, ptr: number, size: number) => number) | null = null;
  const fakePdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF");
  // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI symbols
  const mod = {
    HEAPU8: heap,
    HEAP32: new Int32Array(heap.buffer),
    HEAPF32: new Float32Array(heap.buffer),
    HEAPF64: new Float64Array(heap.buffer),
    _malloc(size: number) {
      const ptr = (nextPtr + 7) & ~7;
      nextPtr = ptr + Math.max(8, size);
      return ptr;
    },
    _free: () => {},
    _FPDF_LoadMemDocument: () => 1,
    _FPDF_CloseDocument: () => {},
    _FPDF_LoadPage: () => 2,
    _FPDF_ClosePage: () => {},
    _FPDFPage_Flatten: () => 1,
    _FPDFPage_GenerateContent: () => 1,
    _FPDFPage_InsertObject: () => {},
    _FPDFPage_CreateAnnot: () => 3,
    _FPDFPage_CloseAnnot: () => {},
    _FPDFAnnot_SetRect: () => 1,
    _FPDFAnnot_SetColor: () => 1,
    _FPDFAnnot_SetStringValue: () => 1,
    _FPDFAnnot_AppendObject: () => 1,
    _FPDFPageObj_CreateNewRect: () => 10,
    _FPDFPageObj_CreateNewPath: () => 11,
    _FPDFPath_LineTo: () => 1,
    _FPDFPath_Close: () => 1,
    _FPDFPath_SetDrawMode: () => 1,
    _FPDFPageObj_SetStrokeColor: () => 1,
    _FPDFPageObj_SetStrokeWidth: () => 1,
    _FPDFPageObj_SetFillColor: () => 1,
    _FPDFPageObj_NewTextObj: () => 12,
    _FPDFText_SetText: () => 1,
    _FPDFPageObj_Transform: () => {},
    _FPDFPageObj_NewImageObj: () => 20,
    _FPDFBitmap_CreateEx: () => 21,
    _FPDFBitmap_Destroy: () => {},
    _FPDFImageObj_SetBitmap: () => (options?.failSetBitmap ? 0 : 1),
    _FPDFImageObj_SetMatrix: () => 1,
    _FPDFPageObj_Destroy: () => {},
    addFunction: (fn: (writer: number, ptr: number, size: number) => number) => {
      writerFn = fn;
      return 1;
    },
    removeFunction: () => {},
    _FPDF_SaveAsCopy: (_doc: number, writer: number) => {
      heap.set(fakePdf, 32);
      return writerFn ? writerFn(writer, 32, fakePdf.length) : 0;
    },
  };
  // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI symbols
  return mod as unknown as PdfiumModule;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setLastSaveImageFallbackWarning(null);
});

describe("Stamp/signature image header inspection and pixel budget (#1384)", () => {
  it("parses PNG, JPEG, and WebP (VP8X/VP8/VP8L) dimensions without decoding pixels", () => {
    expect(parseRasterImageHeader(makePngHeaderBytes(320, 240), "image/png")).toEqual({
      mimeType: "image/png",
      width: 320,
      height: 240,
      pixels: 76_800,
    });
    expect(parseRasterImageHeader(makeJpegHeaderBytes(640, 480, 0xc2), "image/jpeg")).toEqual({
      mimeType: "image/jpeg",
      width: 640,
      height: 480,
      pixels: 307_200,
    });
    expect(parseRasterImageHeader(makeWebpVp8xBytes(800, 600), "image/webp")).toEqual({
      mimeType: "image/webp",
      width: 800,
      height: 600,
      pixels: 480_000,
    });
    expect(parseRasterImageHeader(makeWebpVp8Bytes(200, 100), "image/webp")).toEqual({
      mimeType: "image/webp",
      width: 200,
      height: 100,
      pixels: 20_000,
    });
    expect(parseRasterImageHeader(makeWebpVp8lBytes(128, 64), "image/webp")).toEqual({
      mimeType: "image/webp",
      width: 128,
      height: 64,
      pixels: 8_192,
    });
    expect(parseRasterImageHeader(makePngHeaderBytes(10, 10), "image/jpeg")).toBeNull();
    expect(parseRasterImageHeader(new Uint8Array([0x89, 0x50, 0x4e]), "image/png")).toBeNull();
    expect(decodeImageDataUrlPayload("https://evil.example/a.png")).toBeNull();
  });

  it("rejects oversized image headers BEFORE decoding pixels with VellumError", async () => {
    const env = stubDecoderEnv();
    const bomb = makeAnnot("bomb", 0, "signature", pngDataUrl(10_000, 10_000));
    await expect(prepareAnnotationImagesWithBudget([bomb])).rejects.toMatchObject({
      name: "VellumError",
      code: "PDF_DATA_LIMIT_EXCEEDED",
    });
    expect(MAX_STAMP_IMAGE_PIXELS).toBe(4096 * 4096);
    expect(env.createImageBitmapMock).not.toHaveBeenCalled();
  });

  it("enforces the total decoded pixel budget across multiple unique images in one save", async () => {
    const env = stubDecoderEnv();
    const annots = [
      makeAnnot("s1", 0, "stamp", pngDataUrl(4000, 4000, 1)),
      makeAnnot("s2", 1, "stamp", pngDataUrl(4000, 4000, 2)),
      makeAnnot("s3", 2, "signature", pngDataUrl(2000, 1000, 3)),
    ];
    expect(MAX_TOTAL_STAMP_IMAGE_PIXELS).toBe(32 * 1024 * 1024);
    await expect(prepareAnnotationImagesWithBudget(annots)).rejects.toBeInstanceOf(VellumError);
    await expect(prepareAnnotationImagesWithBudget(annots)).rejects.toMatchObject({
      code: "PDF_DATA_LIMIT_EXCEEDED",
    });
    expect(env.createImageBitmapMock).toHaveBeenCalledTimes(4);
  });

  it("processes images sequentially and releases bitmap & canvas memory after each", async () => {
    const env = stubDecoderEnv({
      onDecode: async () => {
        await new Promise((r) => setTimeout(r, 5));
      },
      width: 4,
      height: 3,
    });
    const annots = [
      makeAnnot("a1", 0, "stamp", pngDataUrl(4, 3, 1)),
      makeAnnot("a2", 0, "stamp", pngDataUrl(4, 3, 2)),
      makeAnnot("a3", 1, "signature", pngDataUrl(4, 3, 3)),
    ];
    const result = await prepareAnnotationImagesWithBudget(annots);
    expect(result.images.size).toBe(3);
    expect(env.getMaxConcurrent()).toBe(1);
    expect(env.closed).toEqual([1, 2, 3]);
    expect(env.canvases).toHaveLength(3);
    for (const canvas of env.canvases) {
      expect(canvas.cleared).toBe(true);
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    }
  });

  it("deduplicates identical image payloads (including whitespace variants) within pixel budget", async () => {
    const env = stubDecoderEnv({ width: 50, height: 50 });
    const rawUrl = pngDataUrl(50, 50, 7);
    const spacedUrl = rawUrl.replace(",", ",\n");
    const annots = [
      makeAnnot("d1", 0, "stamp", rawUrl),
      makeAnnot("d2", 1, "stamp", rawUrl),
      makeAnnot("d3", 2, "signature", spacedUrl),
    ];
    const result = await prepareAnnotationImagesWithBudget(annots, {
      maxImagePixels: 3000,
      maxTotalImagePixels: 3000,
    });
    expect(env.createImageBitmapMock).toHaveBeenCalledTimes(1);
    expect(result.deduplicatedCount).toBe(2);
    expect(result.images.get(rawUrl)).toBe(result.images.get(spacedUrl));
    expect(result.totalSourcePixels).toBe(2500);
  });

  it("deduplicates identical embedded stream objects in saved unencrypted PDFs", () => {
    const payload = "FAKE_IMAGE_BYTES_0123456789";
    const len = payload.length;
    const pdfText = [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 4 0 R /Im2 5 0 R >> >> >> endobj",
      `4 0 obj << /Type /XObject /Subtype /Image /Width 1 /Height 1 /Length ${len} >>\nstream\n${payload}\nendstream\nendobj`,
      `5 0 obj << /Type /XObject /Subtype /Image /Width 1 /Height 1 /Length ${len} >>\nstream\n${payload}\nendstream\nendobj`,
      "trailer << /Root 1 0 R /Size 6 >>\n%%EOF",
    ].join("\n");
    const input = new TextEncoder().encode(pdfText);
    const dedup = deduplicateSavedPdfImages(input, 1, false);
    expect(dedup.deduplicatedStreamCount).toBe(1);
    const outText = new TextDecoder().decode(dedup.bytes);
    expect(outText.match(/FAKE_IMAGE_BYTES_0123456789/g)).toHaveLength(1);
    const skipped = deduplicateSavedPdfImages(input, 1, true);
    expect(skipped.deduplicatedStreamCount).toBe(0);
    expect(skipped.bytes).toBe(input);
  });
});

describe("Stamp/signature fallback warning and abort option (#1385)", () => {
  const pages: PageInfo[] = [
    { pageIndex: 0, width: 612, height: 792, rotation: 0 },
    { pageIndex: 1, width: 612, height: 792, rotation: 0 },
    { pageIndex: 2, width: 612, height: 792, rotation: 0 },
  ];

  it("reports fallback count, pages, and UI event for corrupt images", async () => {
    stubDecoderEnv();
    const corrupt = makeAnnot("bad-1", 0, "stamp", "data:image/png;base64,AAAA");
    const badSig = makeAnnot("bad-2", 2, "signature", "https://evil.example/sig.png");
    const prepared = await prepareAnnotationImagesWithBudget([corrupt, badSig]);
    const events: CustomEvent[] = [];
    const onEvent = (evt: Event) => events.push(evt as CustomEvent);
    globalThis.addEventListener?.("vellum-image-fallback", onEvent);
    try {
      const pdfium = createMinimalSavePdfium();
      const report = bakeAnnotationsAndSaveWithReport(
        pdfium,
        1,
        pages,
        [corrupt, badSig],
        { includeAnnotations: true },
        undefined,
        prepared.images,
      );
      expect(report.imageFallbackWarning).toMatchObject({
        count: 2,
        pages: [1, 3],
        pageIndices: [0, 2],
        signatureCount: 1,
        stampCount: 1,
      });
      expect(report.imageFallbackWarning?.entries.map((e) => e.reason)).toEqual([
        "header_invalid",
        "invalid_url",
      ]);
      expect(getLastSaveImageFallbackWarning()?.count).toBe(2);
      if (typeof globalThis.addEventListener === "function") {
        expect(events).toHaveLength(1);
        expect(events[0]?.detail.pages).toEqual([1, 3]);
      }
    } finally {
      globalThis.removeEventListener?.("vellum-image-fallback", onEvent);
    }
  });

  it("aborts save with VellumError when abortOnSignatureImageFailure is enabled", async () => {
    stubDecoderEnv({ failDecode: true });
    const badSig = makeAnnot("sig-fail", 1, "signature", pngDataUrl(8, 8));
    const prepared = await prepareAnnotationImagesWithBudget([badSig]);
    expect(prepared.fallbackEntries[0]?.reason).toBe("decode_failed");
    const pdfium = createMinimalSavePdfium();
    expect(() =>
      bakeAnnotationsAndSaveWithReport(
        pdfium,
        1,
        pages,
        [badSig],
        { includeAnnotations: true, abortOnSignatureImageFailure: true },
        undefined,
        prepared.images,
      ),
    ).toThrow(expect.objectContaining({ name: "VellumError", code: "ANNOTATION_FAILED" }));
  });

  it("reports embed_failed when PDFium rejects bitmap embedding on a decoded signature", async () => {
    stubDecoderEnv({ width: 4, height: 4 });
    const sig = makeAnnot("sig-embed", 0, "signature", pngDataUrl(4, 4));
    const prepared = await prepareAnnotationImagesWithBudget([sig]);
    const pdfium = createMinimalSavePdfium({ failSetBitmap: true });
    const report = bakeAnnotationsAndSaveWithReport(
      pdfium,
      1,
      pages,
      [sig],
      { includeAnnotations: true },
      undefined,
      prepared.images,
    );
    expect(report.imageFallbackWarning?.entries).toEqual([
      expect.objectContaining({ annotationId: "sig-embed", pageNumber: 1, reason: "embed_failed" }),
    ]);
    expect(() =>
      bakeAnnotationsAndSaveWithReport(
        pdfium,
        1,
        pages,
        [sig],
        { includeAnnotations: true, abortOnSignatureImageFailure: true },
        undefined,
        prepared.images,
      ),
    ).toThrow(expect.objectContaining({ code: "ANNOTATION_FAILED" }));
  });

  it("handles environments without createImageBitmap/OffscreenCanvas safely", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    vi.stubGlobal("OffscreenCanvas", undefined);
    const bomb = makeAnnot("bomb-node", 0, "signature", pngDataUrl(9000, 9000));
    await expect(prepareAnnotationImagesWithBudget([bomb])).rejects.toMatchObject({
      code: "PDF_DATA_LIMIT_EXCEEDED",
    });
    const valid = makeAnnot("sig-node", 1, "signature", pngDataUrl(10, 10));
    const prepared = await prepareAnnotationImagesWithBudget([valid]);
    expect(prepared.images.size).toBe(0);
    expect(prepared.fallbackEntries).toEqual([
      expect.objectContaining({
        annotationId: "sig-node",
        pageNumber: 2,
        reason: "unsupported_environment",
      }),
    ]);
    const pdfium = createMinimalSavePdfium();
    const report = bakeAnnotationsAndSaveWithReport(
      pdfium,
      1,
      pages,
      [valid],
      { includeAnnotations: true },
      undefined,
      prepared.images,
    );
    expect(report.imageFallbackWarning).toMatchObject({
      count: 1,
      pages: [2],
      signatureCount: 1,
      stampCount: 0,
    });
  });

  it("skips text creation cleanly for empty-label fallback stamps", () => {
    const newText = vi.fn(() => 0);
    // biome-ignore-start lint/style/useNamingConvention: PDFium C ABI symbols
    const pdfium = {
      _FPDFPageObj_CreateNewRect: () => 1,
      _FPDFPageObj_SetStrokeColor: () => 1,
      _FPDFPageObj_SetStrokeWidth: () => 1,
      _FPDFPath_SetDrawMode: () => 1,
      _FPDFPageObj_Transform: () => {},
      _FPDFPageObj_NewTextObj: newText,
    } as unknown as VisualAnnotPdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: PDFium C ABI symbols
    const objects: number[] = [];
    const emptyStamp = {
      ...makeAnnot("empty", 0, "stamp", null),
      kind: { type: "stamp" as const, label: "   " },
    };
    appendFlattenedStamp(pdfium, 1, 2, pages[0], emptyStamp, objects);
    expect(objects).toEqual([1]);
    expect(newText).not.toHaveBeenCalled();
  });
});
