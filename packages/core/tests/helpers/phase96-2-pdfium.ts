import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { concatBytes } from "../../src/pdf-crypto.js";
import { zlibDeflateSync } from "../../src/pdf-flate.js";
import { encodeRawLatin1 } from "../../src/pdf-raw-latin1.js";

const require = createRequire(import.meta.url);

// biome-ignore-start lint/style/useNamingConvention: matches PDFium WASM C ABI exports
export interface TestPdfium {
  _FPDF_InitLibrary(): void;
  _FPDF_LoadMemDocument(ptr: number, size: number, password: number): number;
  _FPDF_CloseDocument(doc: number): void;
  _FPDF_LoadPage(doc: number, index: number): number;
  _FPDF_ClosePage(page: number): void;
  _FPDF_GetPageWidthF(page: number): number;
  _FPDF_GetPageHeightF(page: number): number;
  _FPDFBitmap_Create(w: number, h: number, alpha: number): number;
  _FPDFBitmap_FillRect(
    bmp: number,
    l: number,
    t: number,
    w: number,
    h: number,
    color: number,
  ): void;
  _FPDFBitmap_GetBuffer(bmp: number): number;
  _FPDFBitmap_GetStride(bmp: number): number;
  _FPDFBitmap_Destroy(bmp: number): void;
  _FPDF_RenderPageBitmap(
    bmp: number,
    page: number,
    x: number,
    y: number,
    w: number,
    h: number,
    rot: number,
    flags: number,
  ): void;
  _FPDFText_LoadPage(page: number): number;
  _FPDFText_ClosePage(tp: number): void;
  _FPDFText_CountChars(tp: number): number;
  _FPDFText_GetUnicode(tp: number, idx: number): number;
  _FPDFText_GetCharBox(tp: number, idx: number, l: number, r: number, b: number, t: number): number;
  _FPDFText_GetLooseCharBox(tp: number, idx: number, rect: number): number;
  _FPDFBookmark_GetFirstChild(doc: number, bookmark: number): number;
  _FPDFBookmark_GetTitle(bookmark: number, buf: number, bufLen: number): number;
  _FPDFPage_GetAnnotCount(page: number): number;
  _FPDFPage_GetAnnot(page: number, idx: number): number;
  _FPDFPage_CloseAnnot(annot: number): void;
  _FPDFAnnot_GetSubtype(annot: number): number;
  _malloc(size: number): number;
  _free(ptr: number): void;
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  HEAPF64: Float64Array;
}
// biome-ignore-end lint/style/useNamingConvention: matches PDFium WASM C ABI exports

let cachedPdfium: Promise<TestPdfium | null> | null = null;

export function loadLocalPdfium(): Promise<TestPdfium | null> {
  if (cachedPdfium) return cachedPdfium;
  const jsPath = path.resolve(process.cwd(), "packages/core/assets/wasm/pdfium.js");
  const wasmPath = path.resolve(process.cwd(), "packages/core/assets/wasm/pdfium.wasm");
  if (!fs.existsSync(jsPath) || !fs.existsSync(wasmPath)) {
    cachedPdfium = Promise.resolve(null);
    return cachedPdfium;
  }
  const code = fs.readFileSync(jsPath, "utf8");
  const wasmBinary = fs.readFileSync(wasmPath);
  cachedPdfium = new Promise<TestPdfium | null>((resolve, reject) => {
    const modObj = { exports: {} as Record<string, unknown> };
    new Function("module", "exports", "require", "__dirname", "__filename", code)(
      modObj,
      modObj.exports,
      require,
      path.dirname(jsPath),
      jsPath,
    );
    const mod = modObj.exports as Record<string, unknown>;
    mod.wasmBinary = wasmBinary;
    if (mod.calledRun) {
      const p = mod as unknown as TestPdfium;
      p._FPDF_InitLibrary();
      resolve(p);
      return;
    }
    const prev = mod.onRuntimeInitialized as (() => void) | undefined;
    mod.onRuntimeInitialized = () => {
      prev?.();
      const p = mod as unknown as TestPdfium;
      p._FPDF_InitLibrary();
      resolve(p);
    };
    mod.onAbort = reject;
  });
  return cachedPdfium;
}

export function withPdfDoc<T>(pdfium: TestPdfium, bytes: Uint8Array, fn: (doc: number) => T): T {
  const ptr = pdfium._malloc(bytes.byteLength);
  pdfium.HEAPU8.set(bytes, ptr);
  const doc = pdfium._FPDF_LoadMemDocument(ptr, bytes.byteLength, 0);
  if (!doc) {
    pdfium._free(ptr);
    throw new Error("PDFium failed to open PDF bytes");
  }
  try {
    return fn(doc);
  } finally {
    pdfium._FPDF_CloseDocument(doc);
    pdfium._free(ptr);
  }
}

export function countDarkPixels(pdfium: TestPdfium, bytes: Uint8Array, pageIndex = 0): number {
  return withPdfDoc(pdfium, bytes, (doc) => {
    const page = pdfium._FPDF_LoadPage(doc, pageIndex);
    const w = Math.max(1, Math.round(pdfium._FPDF_GetPageWidthF(page)));
    const h = Math.max(1, Math.round(pdfium._FPDF_GetPageHeightF(page)));
    const bmp = pdfium._FPDFBitmap_Create(w, h, 0);
    pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0x10);
    const buf = pdfium._FPDFBitmap_GetBuffer(bmp);
    const stride = pdfium._FPDFBitmap_GetStride(bmp);
    let dark = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = buf + y * stride + x * 4;
        const b = pdfium.HEAPU8[off] ?? 255;
        const g = pdfium.HEAPU8[off + 1] ?? 255;
        const r = pdfium.HEAPU8[off + 2] ?? 255;
        if (r < 200 || g < 200 || b < 200) dark += 1;
      }
    }
    pdfium._FPDFBitmap_Destroy(bmp);
    pdfium._FPDF_ClosePage(page);
    return dark;
  });
}

export function inspectPageText(pdfium: TestPdfium, bytes: Uint8Array, pageIndex = 0) {
  return withPdfDoc(pdfium, bytes, (doc) => {
    const page = pdfium._FPDF_LoadPage(doc, pageIndex);
    const pw = pdfium._FPDF_GetPageWidthF(page);
    const ph = pdfium._FPDF_GetPageHeightF(page);
    const tp = pdfium._FPDFText_LoadPage(page);
    const count = pdfium._FPDFText_CountChars(tp);
    const l = pdfium._malloc(8);
    const r = pdfium._malloc(8);
    const b = pdfium._malloc(8);
    const t = pdfium._malloc(8);
    const loose = pdfium._malloc(16);
    let text = "";
    let minL = Number.POSITIVE_INFINITY;
    let maxR = Number.NEGATIVE_INFINITY;
    let lMinL = Number.POSITIVE_INFINITY;
    let lMaxR = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < count; i++) {
      text += String.fromCharCode(pdfium._FPDFText_GetUnicode(tp, i));
      pdfium._FPDFText_GetCharBox(tp, i, l, r, b, t);
      minL = Math.min(minL, pdfium.HEAPF64[l >> 3] ?? 0);
      maxR = Math.max(maxR, pdfium.HEAPF64[r >> 3] ?? 0);
      pdfium._FPDFText_GetLooseCharBox(tp, i, loose);
      lMinL = Math.min(lMinL, pdfium.HEAPF32[loose >> 2] ?? 0);
      lMaxR = Math.max(lMaxR, pdfium.HEAPF32[(loose + 8) >> 2] ?? 0);
    }
    pdfium._free(l);
    pdfium._free(r);
    pdfium._free(b);
    pdfium._free(t);
    pdfium._free(loose);
    pdfium._FPDFText_ClosePage(tp);
    pdfium._FPDF_ClosePage(page);
    return {
      text,
      pw,
      ph,
      tightNormWidth: count > 0 ? (maxR - minL) / pw : 0,
      looseNormWidth: count > 0 ? (lMaxR - lMinL) / pw : 0,
    };
  });
}

export function readBookmarkAndAnnotCounts(pdfium: TestPdfium, bytes: Uint8Array) {
  return withPdfDoc(pdfium, bytes, (doc) => {
    const bm = pdfium._FPDFBookmark_GetFirstChild(doc, 0);
    let bookmarkTitle = "";
    if (bm) {
      const bufLen = pdfium._FPDFBookmark_GetTitle(bm, 0, 0);
      if (bufLen > 2) {
        const buf = pdfium._malloc(bufLen);
        pdfium._FPDFBookmark_GetTitle(bm, buf, bufLen);
        const raw = pdfium.HEAPU8.subarray(buf, buf + bufLen - 2);
        for (let i = 0; i + 1 < raw.length; i += 2) {
          bookmarkTitle += String.fromCharCode((raw[i] ?? 0) | ((raw[i + 1] ?? 0) << 8));
        }
        pdfium._free(buf);
      }
    }
    const page = pdfium._FPDF_LoadPage(doc, 0);
    const annotCount = pdfium._FPDFPage_GetAnnotCount(page);
    let widgetCount = 0;
    for (let i = 0; i < annotCount; i++) {
      const annot = pdfium._FPDFPage_GetAnnot(page, i);
      if (pdfium._FPDFAnnot_GetSubtype(annot) === 20) widgetCount += 1;
      pdfium._FPDFPage_CloseAnnot(annot);
    }
    pdfium._FPDF_ClosePage(page);
    return { bookmarkTitle, annotCount, widgetCount };
  });
}

export function buildClassicPdf(
  objs: readonly { id: number; body: string }[],
  rootId = 1,
): Uint8Array {
  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n")];
  let cursor = chunks[0]?.byteLength ?? 0;
  const maxId = objs.reduce((m, o) => Math.max(m, o.id), rootId);
  const offsets = new Map<number, number>();
  for (const o of objs) {
    offsets.set(o.id, cursor);
    const chunk = encodeRawLatin1(`${o.id} 0 obj\n${o.body}\nendobj\n`);
    chunks.push(chunk);
    cursor += chunk.byteLength;
  }
  const xrefOff = cursor;
  const lines = [`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= maxId; i++) {
    const off = offsets.get(i);
    lines.push(
      off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n",
    );
  }
  lines.push(
    `trailer << /Size ${maxId + 1} /Root ${rootId} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`,
  );
  chunks.push(encodeRawLatin1(lines.join("")));
  return concatBytes(chunks);
}

/** Builds a real PDF 1.5+ file with FlateDecode `/Type /ObjStm` and `/Type /XRef` stream. */
export function buildObjStmPdf(
  compressedObjs: readonly { id: number; body: string }[],
  directObjs: readonly { id: number; body: string }[],
  rootId = 1,
): Uint8Array {
  const headerParts: string[] = [];
  const bodyParts: string[] = [];
  let relOffset = 0;
  for (const o of compressedObjs) {
    headerParts.push(`${o.id} ${relOffset}`);
    const piece = `${o.body}\n`;
    bodyParts.push(piece);
    relOffset += piece.length;
  }
  const headerText = `${headerParts.join(" ")}\n`;
  const plainObjStm = encodeRawLatin1(headerText + bodyParts.join(""));
  const compressedObjStm = zlibDeflateSync(plainObjStm);

  const maxDirectId = Math.max(
    ...directObjs.map((o) => o.id),
    ...compressedObjs.map((o) => o.id),
    rootId,
  );
  const objStmId = maxDirectId + 1;
  const xrefId = maxDirectId + 2;
  const totalSize = xrefId + 1;

  const chunks: Uint8Array[] = [encodeRawLatin1("%PDF-1.5\n%\xE2\xE3\xCF\xD3\n")];
  let cursor = chunks[0]?.byteLength ?? 0;
  const directOffsets = new Map<number, number>();
  for (const o of directObjs) {
    directOffsets.set(o.id, cursor);
    const chunk = encodeRawLatin1(`${o.id} 0 obj\n${o.body}\nendobj\n`);
    chunks.push(chunk);
    cursor += chunk.byteLength;
  }
  directOffsets.set(objStmId, cursor);
  const stmHead = encodeRawLatin1(
    `${objStmId} 0 obj\n<< /Type /ObjStm /N ${compressedObjs.length} /First ${headerText.length} /Filter /FlateDecode /Length ${compressedObjStm.byteLength} >>\nstream\n`,
  );
  const stmTail = encodeRawLatin1("\nendstream\nendobj\n");
  chunks.push(stmHead, compressedObjStm, stmTail);
  cursor += stmHead.byteLength + compressedObjStm.byteLength + stmTail.byteLength;

  const xrefOffset = cursor;
  directOffsets.set(xrefId, xrefOffset);
  const slotById = new Map<number, number>();
  for (let idx = 0; idx < compressedObjs.length; idx++) {
    const obj = compressedObjs[idx];
    if (obj) slotById.set(obj.id, idx);
  }

  const xrefRaw = new Uint8Array(totalSize * 6);
  const view = new DataView(xrefRaw.buffer);
  view.setUint8(0, 0);
  view.setUint32(1, 0, false);
  view.setUint8(5, 255);
  for (let id = 1; id < totalSize; id++) {
    const base = id * 6;
    const dOff = directOffsets.get(id);
    const slot = slotById.get(id);
    if (dOff !== undefined) {
      view.setUint8(base, 1);
      view.setUint32(base + 1, dOff, false);
      view.setUint8(base + 5, 0);
    } else if (slot !== undefined) {
      view.setUint8(base, 2);
      view.setUint32(base + 1, objStmId, false);
      view.setUint8(base + 5, slot);
    } else {
      view.setUint8(base, 0);
      view.setUint32(base + 1, 0, false);
      view.setUint8(base + 5, 255);
    }
  }
  const xrefHead = encodeRawLatin1(
    `${xrefId} 0 obj\n<< /Type /XRef /Size ${totalSize} /Root ${rootId} 0 R /W [1 4 1] /Length ${xrefRaw.byteLength} >>\nstream\n`,
  );
  const xrefTail = encodeRawLatin1(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`);
  chunks.push(xrefHead, xrefRaw, xrefTail);
  return concatBytes(chunks);
}
