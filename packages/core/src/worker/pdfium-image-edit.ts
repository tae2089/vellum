import type { NormalizedRect } from "../types.js";
import { normalizedRectToPdfBox, pdfRectToNormalized } from "./pdfium-coords.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_IMAGE = 3;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface PdfiumImageEditBindings extends PdfiumModule {
  _FPDFImageObj_GetImagePixelSize?: (obj: number, wPtr: number, hPtr: number) => number;
  _FPDFImageObj_SetMatrix?: (
    obj: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) => number;
  _FPDFPageObj_GetMatrix?: (obj: number, matrixPtr: number) => number;
  _FPDFPageObj_SetMatrix?: (obj: number, matrixPtr: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export interface PdfImageObjectInfo {
  objectIndex: number;
  pageIndex: number;
  rect: NormalizedRect;
  pixelWidth: number;
  pixelHeight: number;
}

function normalizeBounds(
  pdfium: PdfiumModule,
  page: number,
  boundsPtr: number,
  pageWidth: number,
  pageHeight: number,
): NormalizedRect {
  const base = boundsPtr >> 2;
  const left = pdfium.HEAPF32[base] ?? 0;
  const bottom = pdfium.HEAPF32[base + 1] ?? 0;
  const right = pdfium.HEAPF32[base + 2] ?? 0;
  const top = pdfium.HEAPF32[base + 3] ?? 0;
  return pdfRectToNormalized(pdfium, page, left, top, right, bottom, {
    width: pageWidth,
    height: pageHeight,
  });
}

/**
 * Enumerates `FPDF_PAGEOBJ_IMAGE` objects on a page with normalized bounds and intrinsic pixel size.
 */
export function extractPageImageObjects(
  pdfium: PdfiumImageEditBindings,
  docHandle: number,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
): PdfImageObjectInfo[] {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return [];
  const boundsPtr = checkedMalloc(pdfium, 16, "image obj bounds");
  const wPtr = checkedMalloc(pdfium, 4, "image obj w");
  const hPtr = checkedMalloc(pdfium, 4, "image obj h");
  const out: PdfImageObjectInfo[] = [];

  try {
    const count = pdfium._FPDFPage_CountObjects(page);
    for (let i = 0; i < count; i++) {
      const obj = pdfium._FPDFPage_GetObject(page, i);
      if (!obj || pdfium._FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_IMAGE) continue;
      if (
        !pdfium._FPDFPageObj_GetBounds(obj, boundsPtr, boundsPtr + 4, boundsPtr + 8, boundsPtr + 12)
      ) {
        continue;
      }
      let pixelWidth = 0;
      let pixelHeight = 0;
      if (pdfium._FPDFImageObj_GetImagePixelSize?.(obj, wPtr, hPtr)) {
        pixelWidth = pdfium.HEAP32[wPtr >> 2] ?? 0;
        pixelHeight = pdfium.HEAP32[hPtr >> 2] ?? 0;
      }
      out.push({
        objectIndex: i,
        pageIndex,
        rect: normalizeBounds(pdfium, page, boundsPtr, pageWidth, pageHeight),
        pixelWidth,
        pixelHeight,
      });
    }
    return out;
  } finally {
    pdfium._free(hPtr);
    pdfium._free(wPtr);
    pdfium._free(boundsPtr);
    pdfium._FPDF_ClosePage(page);
  }
}

function computePreservedMatrix(
  pdfium: PdfiumImageEditBindings,
  obj: number,
  newBox: { left: number; bottom: number; right: number; top: number },
): [number, number, number, number, number, number] {
  const newW = Math.max(1, newBox.right - newBox.left);
  const newH = Math.max(1, newBox.top - newBox.bottom);
  if (typeof pdfium._FPDFPageObj_GetMatrix !== "function") {
    return [newW, 0, 0, newH, newBox.left, newBox.bottom];
  }
  const boundsPtr = checkedMalloc(pdfium, 16, "image cur bounds");
  const matPtr = checkedMalloc(pdfium, 24, "image cur matrix");
  try {
    const hasBounds = pdfium._FPDFPageObj_GetBounds(
      obj,
      boundsPtr,
      boundsPtr + 4,
      boundsPtr + 8,
      boundsPtr + 12,
    );
    const hasMat = pdfium._FPDFPageObj_GetMatrix(obj, matPtr);
    if (!hasBounds || !hasMat) return [newW, 0, 0, newH, newBox.left, newBox.bottom];
    const bb = boundsPtr >> 2;
    const oldL = pdfium.HEAPF32[bb] ?? 0;
    const oldB = pdfium.HEAPF32[bb + 1] ?? 0;
    const oldW = (pdfium.HEAPF32[bb + 2] ?? 0) - oldL;
    const oldH = (pdfium.HEAPF32[bb + 3] ?? 0) - oldB;
    if (oldW <= 0 || oldH <= 0) return [newW, 0, 0, newH, newBox.left, newBox.bottom];
    const mb = matPtr >> 2;
    const a = pdfium.HEAPF32[mb] ?? 1;
    const b = pdfium.HEAPF32[mb + 1] ?? 0;
    const c = pdfium.HEAPF32[mb + 2] ?? 0;
    const d = pdfium.HEAPF32[mb + 3] ?? 1;
    const e = pdfium.HEAPF32[mb + 4] ?? 0;
    const f = pdfium.HEAPF32[mb + 5] ?? 0;
    const sx = newW / oldW;
    const sy = newH / oldH;
    // Scale linear part & offset relative to old bounds so rotation, flips, and skew persist (#440).
    return [
      a * sx,
      b * sy,
      c * sx,
      d * sy,
      newBox.left + (e - oldL) * sx,
      newBox.bottom + (f - oldB) * sy,
    ];
  } finally {
    pdfium._free(matPtr);
    pdfium._free(boundsPtr);
  }
}

/**
 * Moves and resizes a PDF image object while preserving rotation, flips, and skew (#440)
 * and respecting page `/Rotate` and `/CropBox` (#423).
 */
export function transformPageImageObject(
  pdfium: PdfiumImageEditBindings,
  docHandle: number,
  pageIndex: number,
  objectIndex: number,
  targetRect: NormalizedRect,
  pageWidth: number,
  pageHeight: number,
): boolean {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return false;
  try {
    const obj = pdfium._FPDFPage_GetObject(page, objectIndex);
    if (!obj || pdfium._FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_IMAGE) return false;
    const newBox = normalizedRectToPdfBox(
      pdfium,
      page,
      { x: targetRect.left, y: targetRect.top, width: targetRect.width, height: targetRect.height },
      { width: pageWidth, height: pageHeight },
    );
    const mat = computePreservedMatrix(pdfium, obj, newBox);

    if (pdfium._FPDFImageObj_SetMatrix) {
      const ok = pdfium._FPDFImageObj_SetMatrix(obj, ...mat) !== 0;
      if (ok) pdfium._FPDFPage_GenerateContent(page);
      return ok;
    }
    if (pdfium._FPDFPageObj_SetMatrix) {
      const matPtr = checkedMalloc(pdfium, 24, "image transform matrix");
      try {
        pdfium.HEAPF32.set(mat, matPtr >> 2);
        const ok = pdfium._FPDFPageObj_SetMatrix(obj, matPtr) !== 0;
        if (ok) pdfium._FPDFPage_GenerateContent(page);
        return ok;
      } finally {
        pdfium._free(matPtr);
      }
    }
    return false;
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
}

function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    width += code > 0x2e80 ? fontSize : fontSize * 0.55;
  }
  return width;
}

/**
 * Reflows edited paragraph text into wrapped lines fitting `maxWidthPts` with CJK/Latin awareness.
 */
export function reflowParagraphLines(text: string, maxWidthPts: number, fontSize = 12): string[] {
  const limit = Math.max(fontSize, maxWidthPts);
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push("");
      continue;
    }
    const tokens = para.split(/\s+/).filter(Boolean);
    let current = "";
    for (const token of tokens) {
      const candidate = current ? `${current} ${token}` : token;
      if (current && estimateTextWidth(candidate, fontSize) > limit) {
        lines.push(current);
        current = token;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }

  return lines;
}
