import type { PdfBox } from "./pdfium-redaction.js";
import type { AffineMatrix, PartialRedactionOutcome } from "./pdfium-redaction-image.js";
import { readObjMatrix } from "./pdfium-redaction-image.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_SEGMENT_LINETO = 0;
const FPDF_SEGMENT_BEZIERTO = 1;
const FPDF_SEGMENT_MOVETO = 2;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface PathPdfiumModule extends PartialRedactPdfiumModule {
  _FPDFPath_CountSegments?: (path: number) => number;
  _FPDFPath_GetPathSegment?: (path: number, index: number) => number;
  _FPDFPathSegment_GetType?: (segment: number) => number;
  _FPDFPathSegment_GetPoint?: (segment: number, xPtr: number, yPtr: number) => number;
  _FPDFPathSegment_GetClose?: (segment: number) => number;
  _FPDFPageObj_CreateNewPath?: (x: number, y: number) => number;
  _FPDFPath_MoveTo?: (path: number, x: number, y: number) => number;
  _FPDFPath_LineTo?: (path: number, x: number, y: number) => number;
  _FPDFPath_BezierTo?: (
    path: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    x3: number,
    y3: number,
  ) => number;
  _FPDFPath_Close?: (path: number) => number;
  _FPDFPath_GetDrawMode?: (path: number, fillModePtr: number, strokePtr: number) => number;
  _FPDFPageObj_GetStrokeColor?: (
    obj: number,
    rPtr: number,
    gPtr: number,
    bPtr: number,
    aPtr: number,
  ) => number;
  _FPDFPageObj_SetStrokeColor?: (obj: number, r: number, g: number, b: number, a: number) => number;
  _FPDFPageObj_GetStrokeWidth?: (obj: number, widthPtr: number) => number;
  _FPDFPageObj_SetStrokeWidth?: (obj: number, width: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

interface PathSeg {
  type: number;
  x: number;
  y: number;
  closed: boolean;
}

interface SubPath {
  segs: PathSeg[];
  bbox: PdfBox;
}

function boxesOverlap(a: PdfBox, b: PdfBox): boolean {
  return a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
}

function transformPt(x: number, y: number, m: AffineMatrix | null): { x: number; y: number } {
  if (!m) return { x, y };
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

function hasPathInspectApis(pdfium: PathPdfiumModule): boolean {
  return (
    typeof pdfium._FPDFPath_CountSegments === "function" &&
    typeof pdfium._FPDFPath_GetPathSegment === "function" &&
    typeof pdfium._FPDFPathSegment_GetType === "function" &&
    typeof pdfium._FPDFPathSegment_GetPoint === "function"
  );
}

function readSubPaths(pdfium: PathPdfiumModule, obj: number): SubPath[] | null {
  if (!hasPathInspectApis(pdfium)) return null;
  const count = pdfium._FPDFPath_CountSegments?.(obj) ?? -1;
  if (count <= 0) return null;
  const mat = readObjMatrix(pdfium, obj);
  const ptPtr = checkedMalloc(pdfium, 8, "path seg pt");
  const subs: SubPath[] = [];
  let cur: PathSeg[] = [];

  const flush = (): void => {
    if (cur.length === 0) return;
    let left = Number.POSITIVE_INFINITY;
    let bottom = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.NEGATIVE_INFINITY;
    for (const s of cur) {
      const p = transformPt(s.x, s.y, mat);
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
      bottom = Math.min(bottom, p.y);
      top = Math.max(top, p.y);
    }
    subs.push({ segs: cur, bbox: { left, bottom, right, top } });
    cur = [];
  };

  try {
    for (let i = 0; i < count; i++) {
      const seg = pdfium._FPDFPath_GetPathSegment?.(obj, i) ?? 0;
      if (!seg) continue;
      const type = pdfium._FPDFPathSegment_GetType?.(seg) ?? -1;
      if (!pdfium._FPDFPathSegment_GetPoint?.(seg, ptPtr, ptPtr + 4)) return null;
      const x = pdfium.HEAPF32[ptPtr >> 2] ?? 0;
      const y = pdfium.HEAPF32[(ptPtr + 4) >> 2] ?? 0;
      const closed = (pdfium._FPDFPathSegment_GetClose?.(seg) ?? 0) === 1;
      if (type === FPDF_SEGMENT_MOVETO && cur.length > 0) flush();
      cur.push({ type, x, y, closed });
    }
    flush();
  } finally {
    pdfium._free(ptPtr);
  }
  return subs;
}

/**
 * Allows skipping ONLY simple straight table rules or plain rectangular backgrounds (#700).
 * Outlined glyphs, signatures, and multi-segment curves ALWAYS return `false`.
 */
export function isSimpleStructuralPath(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
): boolean {
  const pathW = Math.max(0, objBox.right - objBox.left);
  const pathH = Math.max(0, objBox.top - objBox.bottom);
  const pathArea = pathW * pathH;
  if (pathArea <= 0) return false;
  let covered = 0;
  for (const b of boxes) {
    const ix = Math.max(0, Math.min(objBox.right, b.right) - Math.max(objBox.left, b.left));
    const iy = Math.max(0, Math.min(objBox.top, b.top) - Math.max(objBox.bottom, b.bottom));
    covered += ix * iy;
  }
  if (covered >= pathArea * 0.5) return false;

  const pMod = pdfium as PathPdfiumModule;
  const segCount = pMod._FPDFPath_CountSegments?.(obj) ?? -1;
  if (segCount <= 0 || segCount > 6) return false;
  if (typeof pMod._FPDFPath_GetPathSegment === "function") {
    for (let i = 0; i < segCount; i++) {
      const seg = pMod._FPDFPath_GetPathSegment(obj, i);
      if (seg && pMod._FPDFPathSegment_GetType?.(seg) === FPDF_SEGMENT_BEZIERTO) return false;
    }
  }
  const isThinRule = pathW <= 3 || pathH <= 3;
  const isPlainRect = segCount <= 5;
  return isThinRule || isPlainRect;
}

function copyPathStyle(pMod: PathPdfiumModule, srcObj: number, dstObj: number): void {
  const scratch = checkedMalloc(pMod, 16, "path style scratch");
  try {
    const b = scratch >> 2;
    if (pMod._FPDFPath_GetDrawMode?.(srcObj, scratch, scratch + 4)) {
      pMod._FPDFPath_SetDrawMode(dstObj, pMod.HEAP32[b] ?? 0, pMod.HEAP32[b + 1] ?? 0);
    }
    if (pMod._FPDFPageObj_GetFillColor?.(srcObj, scratch, scratch + 4, scratch + 8, scratch + 12)) {
      pMod._FPDFPageObj_SetFillColor(
        dstObj,
        (pMod.HEAP32[b] ?? 0) >>> 0,
        (pMod.HEAP32[b + 1] ?? 0) >>> 0,
        (pMod.HEAP32[b + 2] ?? 0) >>> 0,
        (pMod.HEAP32[b + 3] ?? 255) >>> 0,
      );
    }
    if (
      pMod._FPDFPageObj_GetStrokeColor?.(srcObj, scratch, scratch + 4, scratch + 8, scratch + 12)
    ) {
      pMod._FPDFPageObj_SetStrokeColor?.(
        dstObj,
        (pMod.HEAP32[b] ?? 0) >>> 0,
        (pMod.HEAP32[b + 1] ?? 0) >>> 0,
        (pMod.HEAP32[b + 2] ?? 0) >>> 0,
        (pMod.HEAP32[b + 3] ?? 255) >>> 0,
      );
    }
    if (pMod._FPDFPageObj_GetStrokeWidth?.(srcObj, scratch)) {
      pMod._FPDFPageObj_SetStrokeWidth?.(dstObj, pMod.HEAPF32[b] ?? 1);
    }
  } finally {
    pMod._free(scratch);
  }
}

function appendOneSeg(
  pMod: PathPdfiumModule,
  dst: number,
  segs: readonly PathSeg[],
  idx: number,
): number {
  const s = segs[idx];
  if (!s) return -1;
  if (s.type === FPDF_SEGMENT_MOVETO) {
    if (!pMod._FPDFPath_MoveTo?.(dst, s.x, s.y)) return -1;
    if (s.closed) pMod._FPDFPath_Close?.(dst);
    return idx + 1;
  }
  if (s.type === FPDF_SEGMENT_LINETO) {
    if (!pMod._FPDFPath_LineTo?.(dst, s.x, s.y)) return -1;
    if (s.closed) pMod._FPDFPath_Close?.(dst);
    return idx + 1;
  }
  if (s.type === FPDF_SEGMENT_BEZIERTO) {
    const c2 = segs[idx + 1];
    const end = segs[idx + 2];
    if (!c2 || !end || !pMod._FPDFPath_BezierTo?.(dst, s.x, s.y, c2.x, c2.y, end.x, end.y)) {
      return -1;
    }
    if (end.closed) pMod._FPDFPath_Close?.(dst);
    return idx + 3;
  }
  return -1;
}

function appendSubPath(pMod: PathPdfiumModule, dst: number, sub: SubPath): boolean {
  let i = 0;
  while (i < sub.segs.length) {
    const next = appendOneSeg(pMod, dst, sub.segs, i);
    if (next < 0) return false;
    i = next;
  }
  return true;
}

/**
 * Splits a multi-subpath vector path (e.g. outlined text) and removes every subpath whose
 * page-space bounding box overlaps a redaction mask (#700). Never leaves masked glyphs intact.
 */
export function redactPathObject(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  obj: number,
  boxes: PdfBox[],
): PartialRedactionOutcome {
  const pMod = pdfium as PathPdfiumModule;
  const subs = readSubPaths(pMod, obj);
  if (!subs || subs.length <= 1) return "fallback-remove";
  const survivors = subs.filter((sub) => !boxes.some((b) => boxesOverlap(sub.bbox, b)));
  if (survivors.length === subs.length) return "untouched";
  if (survivors.length === 0) return "fallback-remove";
  if (typeof pMod._FPDFPageObj_CreateNewPath !== "function") return "fallback-remove";

  const first = survivors[0]?.segs[0];
  if (!first) return "fallback-remove";
  const rebuilt = pMod._FPDFPageObj_CreateNewPath(first.x, first.y);
  if (!rebuilt) return "fallback-remove";
  let ok = true;
  for (const sub of survivors) {
    if (!appendSubPath(pMod, rebuilt, sub)) {
      ok = false;
      break;
    }
  }
  if (!ok) {
    pMod._FPDFPageObj_Destroy(rebuilt);
    return "fallback-remove";
  }
  copyPathStyle(pMod, obj, rebuilt);
  const mat = readObjMatrix(pMod, obj);
  if (mat && typeof pMod._FPDFPageObj_SetMatrix === "function") {
    const matPtr = checkedMalloc(pMod, 24, "rebuilt path mat");
    try {
      const mb = matPtr >> 2;
      pMod.HEAPF32[mb] = mat.a;
      pMod.HEAPF32[mb + 1] = mat.b;
      pMod.HEAPF32[mb + 2] = mat.c;
      pMod.HEAPF32[mb + 3] = mat.d;
      pMod.HEAPF32[mb + 4] = mat.e;
      pMod.HEAPF32[mb + 5] = mat.f;
      pMod._FPDFPageObj_SetMatrix(rebuilt, matPtr);
    } finally {
      pMod._free(matPtr);
    }
  }
  if (!pMod._FPDFPage_RemoveObject(page, obj)) {
    pMod._FPDFPageObj_Destroy(rebuilt);
    return "fallback-remove";
  }
  pMod._FPDFPageObj_Destroy(obj);
  pMod._FPDFPage_InsertObject(page, rebuilt);
  return "redacted";
}
