import { describe, expect, it, vi } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import type { PageInfo } from "../src/types.js";
import {
  exportStoreXfdf,
  importStoreXfdf,
  remapStoreAnnotationsForRotatePage,
} from "../src/worker/annotation-store-bridge.js";
import {
  normalizeXfdfBodyForPageSizes,
  rotateAnnotationCoords,
  serializeAnnotationsToPdfXfdf,
} from "../src/worker/annotation-store-xfdf.js";
import {
  linkReplyAnnotationsInPdf,
  toPdfDateString,
  writeAnnotationMetadata,
} from "../src/worker/pdfium-annot-metadata.js";
import { createAnnotationPageObjects } from "../src/worker/pdfium-annot-objects.js";
import type { VisualAnnotPdfiumModule } from "../src/worker/pdfium-annot-visuals.js";
import type { VellumCoreModule } from "../src/worker/pdfium-types.js";

function makeMockCore(initial: Annotation[] = []) {
  let store = [...initial];
  let scratch: Annotation[] = [];
  const mem = new Uint8Array(128 * 1024);
  let nextPtr = 64;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const readC = (ptr: number) => {
    let end = ptr;
    while (mem[end] !== 0) end++;
    return dec.decode(mem.subarray(ptr, end));
  };
  const writeC = (text: string) => {
    const bytes = enc.encode(text);
    const p = (nextPtr + 7) & ~7;
    nextPtr = p + bytes.byteLength + 8;
    mem.set(bytes, p);
    mem[p + bytes.byteLength] = 0;
    return p;
  };
  // biome-ignore-start lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
  const core = {
    HEAPU8: mem,
    UTF8ToString: readC,
    _malloc: (s: number) => {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + Math.max(8, s);
      return p;
    },
    _free: () => {},
    _vellum_rs_free_string: () => {},
    _vellum_rs_store_create: () => 2,
    _vellum_rs_store_destroy: () => {
      scratch = [];
    },
    _vellum_rs_store_clear: () => {
      store = [];
      return 1;
    },
    _vellum_rs_store_add_json: (_h: number, jsonPtr: number) => {
      const parsed = JSON.parse(readC(jsonPtr)) as Annotation;
      store.push(parsed);
      return writeC(parsed.id);
    },
    _vellum_rs_store_export_json: (handle: number) =>
      writeC(JSON.stringify(handle === 2 ? scratch : store)),
    _vellum_rs_store_import_xfdf: (_h: number, xfdfPtr: number) => {
      const xml = readC(xfdfPtr);
      const matches = [...xml.matchAll(/name="([^"]+)"[^>]*rect="([^"]+)"/g)];
      scratch = matches.map((m) => {
        const [x1, y1, x2, y2] = (m[2] ?? "0,0,0,0").split(",").map(Number);
        return {
          id: m[1] ?? "x",
          pageIndex: 0,
          rect: {
            x: x1 ?? 0,
            y: y1 ?? 0,
            width: (x2 ?? 0) - (x1 ?? 0),
            height: (y2 ?? 0) - (y1 ?? 0),
          },
          color: { r: 255, g: 235, b: 59, a: 255 },
          author: null,
          createdAt: null,
          kind: { type: "note" as const, contents: "imported" },
        };
      });
      return scratch.length;
    },
  } as unknown as VellumCoreModule;
  // biome-ignore-end lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
  return { core, getStore: () => store };
}

function makeVisualPdfium() {
  const mem = new Uint8Array(64 * 1024);
  let nextPtr = 64;
  const transforms: number[][] = [];
  const textCalls: string[] = [];
  const pathPoints: Array<Array<[number, number]>> = [];
  let activePath: Array<[number, number]> | null = null;
  const setStringCalls: Array<{ key: string; value: string }> = [];

  const readC = (ptr: number) => {
    let end = ptr;
    while (mem[end] !== 0) end++;
    return new TextDecoder().decode(mem.subarray(ptr, end));
  };
  const readUtf16 = (ptr: number) => {
    const out: number[] = [];
    for (let i = ptr; i + 1 < mem.length; i += 2) {
      const code = (mem[i] ?? 0) | ((mem[i + 1] ?? 0) << 8);
      if (code === 0) break;
      out.push(code);
    }
    return String.fromCharCode(...out);
  };
  // biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
  const mod = {
    HEAPU8: mem,
    HEAP32: new Int32Array(mem.buffer),
    HEAPF32: new Float32Array(mem.buffer),
    HEAPF64: new Float64Array(mem.buffer),
    _malloc: (s: number) => {
      const p = (nextPtr + 7) & ~7;
      nextPtr = p + Math.max(8, s);
      return p;
    },
    _free: () => {},
    _FPDFPageObj_CreateNewPath: (x: number, y: number) => {
      activePath = [[x, y]];
      pathPoints.push(activePath);
      return pathPoints.length;
    },
    _FPDFPath_LineTo: (_p: number, x: number, y: number) => {
      activePath?.push([x, y]);
      return 1;
    },
    _FPDFPath_Close: () => 1,
    _FPDFPageObj_SetStrokeColor: () => 1,
    _FPDFPageObj_SetStrokeWidth: () => 1,
    _FPDFPageObj_SetFillColor: () => 1,
    _FPDFPath_SetDrawMode: () => {},
    _FPDFPageObj_NewTextObj: () => 99,
    _FPDFPageObj_GetBounds: (_obj: number, ptr: number) => {
      new Float32Array(mem.buffer, ptr, 4).set([1, -1, 348, 34]);
      return 1;
    },
    _FPDFText_SetText: (_obj: number, ptr: number) => {
      textCalls.push(readUtf16(ptr));
      return 1;
    },
    _FPDFPageObj_Transform: (
      _obj: number,
      a: number,
      b: number,
      c: number,
      d: number,
      e: number,
      f: number,
    ) => {
      transforms.push([a, b, c, d, e, f]);
    },
    _FPDFAnnot_SetStringValue: (_annot: number, keyPtr: number, valPtr: number) => {
      setStringCalls.push({ key: readC(keyPtr), value: readUtf16(valPtr) });
      return 1;
    },
  } as unknown as VisualAnnotPdfiumModule;
  // biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols
  return { mod, transforms, textCalls, pathPoints, setStringCalls };
}

describe("Batch 16 XFDF, annotation export, flattening & rotate (#516, #517, #518, #558, #559, #575)", () => {
  const a4: PageInfo = { pageIndex: 0, width: 595.28, height: 841.89, rotation: 0 };
  const letter: PageInfo = { pageIndex: 1, width: 612, height: 792, rotation: 0 };

  it("#516/#517/#518: normalizes A4/mixed XFDF coords, exports PDF points, polyline & dates, merges by default", () => {
    const existing: Annotation = {
      id: "keep-me",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.05 },
      color: { r: 255, g: 235, b: 59, a: 255 },
      author: "Kim",
      createdAt: "2026-12-25T09:00:00Z",
      kind: {
        type: "polygon",
        vertices: [
          { x: 0.1, y: 0.1 },
          { x: 0.3, y: 0.2 },
        ],
        strokeWidth: 2,
        closed: false,
      },
    };
    const { core, getStore } = makeMockCore([existing]);
    const xfdfIn = `<xfdf><annots><highlight page="0" name="h1" rect="100,750,200,770" /></annots></xfdf>`;
    const normalized = normalizeXfdfBodyForPageSizes(xfdfIn, [a4, letter]);
    expect(normalized).toContain(((841.89 - 770) / 841.89).toFixed(6));
    expect(normalized).toContain(((841.89 - 750) / 841.89).toFixed(6));

    const count = importStoreXfdf(core, 1, xfdfIn, [a4, letter]);
    expect(count).toBe(1);
    expect(getStore().map((a) => a.id)).toEqual(["keep-me", "h1"]);

    // Explicit replace mode drops existing annotations.
    importStoreXfdf(core, 1, xfdfIn, [a4, letter], { mode: "replace" });
    expect(getStore().map((a) => a.id)).toEqual(["h1"]);

    const exported = exportStoreXfdf(core, 1, [a4, letter]);
    expect(exported).toContain("rect=");
    const polyOut = serializeAnnotationsToPdfXfdf([existing], [a4]);
    expect(polyOut).toContain("<polyline ");
    expect(polyOut).toContain('creationdate="D:20261225090000Z"');
  });

  it("#558: flattens watermark centered/rotated, callout with leader line, note as icon, replies omitted", () => {
    const { mod, transforms, textCalls, pathPoints } = makeVisualPdfium();
    const wm: Annotation = {
      id: "wm1",
      pageIndex: 0,
      rect: { x: 0, y: 0, width: 1, height: 1 },
      color: { r: 220, g: 38, b: 38, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "watermark", text: "CONFIDENTIAL", opacity: 0.25, rotationDeg: -35 },
    };
    const wmObjs = createAnnotationPageObjects(mod, 1, 1, a4, wm);
    expect(wmObjs).toHaveLength(1);
    expect(textCalls).toEqual(["CONFIDENTIAL"]);
    expect(transforms).toHaveLength(1);
    const [a, b] = transforms[0] ?? [1, 0];
    expect(Math.abs(b)).toBeGreaterThan(0.4); // rotated matrix
    expect(Math.abs(a)).toBeLessThan(0.95);

    const callout: Annotation = {
      id: "c1",
      pageIndex: 0,
      rect: { x: 0.5, y: 0.2, width: 0.3, height: 0.1 },
      color: { r: 33, g: 150, b: 243, a: 255 },
      author: null,
      createdAt: null,
      kind: {
        type: "callout",
        text: "Look here",
        anchor: { x: 0.2, y: 0.3 },
        knee: { x: 0.4, y: 0.25 },
      },
    };
    const prevPaths = pathPoints.length;
    const calloutObjs = createAnnotationPageObjects(mod, 1, 1, a4, callout);
    expect(calloutObjs.length).toBeGreaterThanOrEqual(2);
    expect(pathPoints[prevPaths]?.length).toBe(3); // anchor -> knee -> box edge

    const note: Annotation = {
      id: "n1",
      pageIndex: 0,
      rect: { x: 0.2, y: 0.2, width: 0.05, height: 0.05 },
      color: { r: 255, g: 193, b: 7, a: 255 },
      author: "Kim",
      createdAt: null,
      kind: { type: "note", contents: "Very long note that must not cover body text" },
    };
    const textCountBefore = textCalls.length;
    const noteObjs = createAnnotationPageObjects(mod, 1, 1, a4, note);
    expect(noteObjs.length).toBeGreaterThanOrEqual(2);
    expect(textCalls.length).toBe(textCountBefore); // NO text object emitted

    const reply: Annotation = { ...note, id: "r1", inReplyTo: "n1" };
    expect(createAnnotationPageObjects(mod, 1, 1, a4, reply)).toEqual([]);
  });

  it("#559: writes /NM, /T (incl. Korean), /CreationDate, /M, /State and links replies with /IRT", () => {
    const { mod, setStringCalls } = makeVisualPdfium();
    const parent: Annotation = {
      id: "note-parent",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 },
      color: { r: 255, g: 235, b: 59, a: 255 },
      author: "김철수",
      createdAt: "2026-12-25T12:34:56Z",
      status: "accepted",
      kind: { type: "note", contents: "원본 메모" },
    };
    writeAnnotationMetadata(mod, 10, parent);
    expect(setStringCalls).toEqual([
      { key: "NM", value: "note-parent" },
      { key: "T", value: "김철수" },
      { key: "CreationDate", value: "D:20261225123456Z" },
      { key: "M", value: "D:20261225123456Z" },
      { key: "StateModel", value: "Review" },
      { key: "State", value: "Accepted" },
    ]);
    expect(toPdfDateString("D:20260101000000Z")).toBe("D:20260101000000Z");

    const pdfLines = [
      "%PDF-1.4",
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R] >>\nendobj",
      "4 0 obj\n<< /Type /Annot /Subtype /Text /NM (note-parent) /T (Kim) >>\nendobj",
      "5 0 obj\n<< /Type /Annot /Subtype /Text /NM (note-reply) /T (Lee) >>\nendobj",
      "xref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000202 00000 n \n0000000274 00000 n \n",
      "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n345\n%%EOF\n",
    ].join("\n");
    const reply: Annotation = {
      ...parent,
      id: "note-reply",
      inReplyTo: "note-parent",
      kind: { type: "note", contents: "Reply mentioning /IRT in text" },
    };
    const updated = new TextDecoder("latin1").decode(
      linkReplyAnnotationsInPdf(new TextEncoder().encode(pdfLines), [parent, reply]),
    );
    expect(updated).toContain("/IRT 4 0 R /RT /R");
    expect(updated).toContain("/Prev 345");

    // Idempotent when real /IRT reference already exists.
    const twice = new TextDecoder("latin1").decode(
      linkReplyAnnotationsInPdf(new TextEncoder().encode(updated), [parent, reply]),
    );
    expect(twice.match(/\/IRT\s+4\s+0\s+R/g)?.length).toBe(1);
  });

  it("#575: remaps annotations on page rotation (90/180/270) via Rust FFI or TS fallback", () => {
    const remapRotate = vi.fn(() => 1);
    // biome-ignore-start lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
    const rustCore = {
      _vellum_rs_store_remap_rotate_page: remapRotate,
    } as unknown as VellumCoreModule;
    // biome-ignore-end lint/style/useNamingConvention: External Rust Emscripten C ABI symbols
    remapStoreAnnotationsForRotatePage(rustCore, 3, 1, 90);
    expect(remapRotate).toHaveBeenCalledWith(3, 1, 90);

    const rectAnnot: Annotation = {
      id: "r1",
      pageIndex: 0,
      rect: { x: 0.1, y: 0.1, width: 0.3, height: 0.1 },
      color: { r: 255, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: null,
      kind: { type: "rectangle", strokeWidth: 2, fill: null },
    };
    const r90 = rotateAnnotationCoords(rectAnnot, 90).rect;
    expect(r90.x).toBeCloseTo(0.8, 4);
    expect(r90.y).toBeCloseTo(0.1, 4);
    expect(r90.width).toBeCloseTo(0.1, 4);
    expect(r90.height).toBeCloseTo(0.3, 4);

    const { core, getStore } = makeMockCore([rectAnnot]);
    remapStoreAnnotationsForRotatePage(core, 1, 0, 180);
    expect(getStore()[0]?.rect.x).toBeCloseTo(0.6, 4);
    expect(getStore()[0]?.rect.y).toBeCloseTo(0.8, 4);
  });
});
