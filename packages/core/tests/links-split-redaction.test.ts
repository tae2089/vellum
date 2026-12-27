import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter } from "../src/types.js";
import { extractPageLinks } from "../src/worker/pdfium-links.js";
import { extractPdfPages } from "../src/worker/pdfium-page-ops.js";
import { applyPdfRedactions } from "../src/worker/pdfium-redaction.js";
import type { PdfiumModule } from "../src/worker/pdfium-types.js";

describe("links, page extract & precision redaction", () => {
  it("extracts internal destination and external URI links with normalized rects", () => {
    const mem = new Uint8Array(4096);
    const i32 = new Int32Array(mem.buffer);
    const f32 = new Float32Array(mem.buffer);
    let nextPtr = 64;
    const malloc = (size: number) => {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + size;
      return p;
    };
    const links = [101, 102];
    const uriBytes = new TextEncoder().encode("https://example.com\0");

    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const mod = {
      HEAPU8: mem,
      HEAP32: i32,
      HEAPF32: f32,
      _malloc: malloc,
      _free: vi.fn(),
      _FPDF_LoadPage: vi.fn(() => 10),
      _FPDF_ClosePage: vi.fn(),
      _FPDFLink_Enumerate: vi.fn((_p: number, posPtr: number, outLinkPtr: number) => {
        const idx = i32[posPtr >> 2];
        if (idx >= links.length) return 0;
        i32[outLinkPtr >> 2] = links[idx];
        i32[posPtr >> 2] = idx + 1;
        return 1;
      }),
      _FPDFLink_GetAnnotRect: vi.fn((_l: number, rPtr: number) => {
        const b = rPtr >> 2;
        f32[b] = 50;
        f32[b + 1] = 700;
        f32[b + 2] = 250;
        f32[b + 3] = 660;
        return 1;
      }),
      _FPDFLink_GetDest: vi.fn((_d: number, link: number) => (link === 101 ? 500 : 0)),
      _FPDFDest_GetDestPageIndex: vi.fn(() => 1),
      _FPDFLink_GetAction: vi.fn((link: number) => (link === 102 ? 600 : 0)),
      _FPDFAction_GetType: vi.fn(() => 3),
      _FPDFAction_GetDest: vi.fn(() => 0),
      _FPDFAction_GetURIPath: vi.fn((_d: number, _a: number, bufPtr: number, bufLen: number) => {
        if (bufPtr && bufLen >= uriBytes.byteLength) mem.set(uriBytes, bufPtr);
        return uriBytes.byteLength;
      }),
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    const extracted = extractPageLinks(mod, 1, 0, 500, 800);
    expect(extracted).toHaveLength(2);
    expect(extracted[0]).toMatchObject({ destPageIndex: 1, uri: null });
    expect(extracted[1]).toMatchObject({ destPageIndex: null, uri: "https://example.com" });
  });

  it("extracts selected pages via _FPDF_ImportPagesByIndex into a temp doc", () => {
    const mem = new Uint8Array(4096);
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45]);
    const imported: number[] = [];
    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const mod = {
      HEAPU8: mem,
      HEAP32: new Int32Array(mem.buffer),
      _malloc: () => 64,
      _free: vi.fn(),
      _FPDF_CreateNewDocument: vi.fn(() => 999),
      _FPDF_CloseDocument: vi.fn(),
      _FPDF_ImportPagesByIndex: vi.fn((_d: number, _s: number, ptr: number, len: number) => {
        const i32 = new Int32Array(mem.buffer);
        for (let i = 0; i < len; i++) imported.push(i32[(ptr >> 2) + i]);
        return 1;
      }),
      addFunction: vi.fn((cb: (_p: number, data: number, size: number) => number) => {
        mem.set(pdfBytes, 256);
        cb(0, 256, pdfBytes.byteLength);
        return 7;
      }),
      removeFunction: vi.fn(),
      _FPDF_SaveAsCopy: vi.fn(() => 1),
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    const out = extractPdfPages(mod, 1, [1, 0], 3);
    expect(out.byteLength).toBe(5);
    expect(imported).toEqual([1, 0]);
  });

  it("removes only intersecting child objects inside a Form XObject during redaction", () => {
    const mem = new Uint8Array(4096);
    const f32 = new Float32Array(mem.buffer);
    const destroyed: number[] = [];
    const formRemoved: number[] = [];
    const pageRemoved: number[] = [];
    const pageInserted: number[] = [];

    // biome-ignore-start lint/style/useNamingConvention: Mock PDFium C ABI symbols
    const mod = {
      HEAPF32: f32,
      _malloc: () => 64,
      _free: vi.fn(),
      _FPDF_LoadPage: vi.fn(() => 10),
      _FPDF_ClosePage: vi.fn(),
      _FPDFPage_CountObjects: vi.fn(() => 1),
      _FPDFPage_GetObject: vi.fn(() => 50),
      _FPDFPageObj_GetType: vi.fn((obj: number) => (obj === 50 ? 5 : 1)),
      _FPDFFormObj_CountObjects: vi.fn(() => 2),
      _FPDFFormObj_GetObject: vi.fn((_f: number, idx: number) => (idx === 0 ? 51 : 52)),
      _FPDFPageObj_GetBounds: vi.fn((obj: number, l: number, b: number, r: number, t: number) => {
        if (obj === 50) {
          f32[l >> 2] = 0;
          f32[b >> 2] = 0;
          f32[r >> 2] = 500;
          f32[t >> 2] = 800;
        } else if (obj === 51) {
          f32[l >> 2] = 10;
          f32[b >> 2] = 700;
          f32[r >> 2] = 200;
          f32[t >> 2] = 750;
        } else {
          f32[l >> 2] = 10;
          f32[b >> 2] = 100;
          f32[r >> 2] = 200;
          f32[t >> 2] = 150;
        }
        return 1;
      }),
      _FPDFFormObj_RemoveObject: vi.fn((_f: number, c: number) => {
        formRemoved.push(c);
        return 1;
      }),
      _FPDFPage_RemoveObject: vi.fn((_p: number, o: number) => {
        pageRemoved.push(o);
        return 1;
      }),
      _FPDFPageObj_Destroy: vi.fn((o: number) => destroyed.push(o)),
      _FPDFPageObj_CreateNewRect: vi.fn(() => 99),
      _FPDFPageObj_SetFillColor: vi.fn(() => 1),
      _FPDFPath_SetDrawMode: vi.fn(() => 1),
      _FPDFPage_InsertObject: vi.fn((_p: number, o: number) => pageInserted.push(o)),
      _FPDFPage_GenerateContent: vi.fn(() => 1),
      _FPDFPage_GetAnnotCount: vi.fn(() => 0),
      _FPDFPage_GetAnnot: vi.fn(() => 0),
      _FPDFAnnot_GetRect: vi.fn(() => 0),
    } as unknown as PdfiumModule;
    // biome-ignore-end lint/style/useNamingConvention: Mock PDFium C ABI symbols

    const result = applyPdfRedactions(
      mod,
      1,
      [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }],
      [{ pageIndex: 0, rect: { x: 0, y: 0, width: 0.5, height: 0.2 } }],
    );
    expect(result.removedObjects).toBe(1);
    // Survivor 52 is hoisted to page; wrapper 50 (with hit child 51) is detached and destroyed (#572).
    expect(formRemoved).toEqual([52]);
    expect(pageInserted).toContain(52);
    expect(pageRemoved).toEqual([50]);
    expect(destroyed).toEqual([50]);
  });

  it("redacts all search matches via VellumEngine.redactSearchMatches", async () => {
    const applyRedactions = vi.fn(async () => ({
      pagesModified: 1,
      removedObjects: 2,
      appliedRegions: 1,
    }));
    const adapter: DocumentAdapter = {
      id: "mock",
      canHandle: () => true,
      load: async () => ({
        title: "doc.pdf",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 500, height: 800, rotation: 0 }],
        outline: [],
      }),
      renderPage: async () => undefined,
      search: async (query) => ({
        query,
        matches: [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }] }],
      }),
      applyRedactions,
      dispose: () => undefined,
    };
    const engine = new VellumEngine({ adapters: [adapter] });
    await engine.load(new Uint8Array([1]));
    const res = await engine.redactSearchMatches("secret");
    expect(res.appliedRegions).toBe(1);
    expect(applyRedactions).toHaveBeenCalledWith([
      { pageIndex: 0, rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.04 } },
    ]);
  });
});
