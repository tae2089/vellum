import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";

export type Matrix6 = [number, number, number, number, number, number];
export const IDENTITY_MATRIX: Matrix6 = [1, 0, 0, 1, 0, 0];

/** Multiplies `parent * local` in PDF 2D affine form `[a, b, c, d, e, f]`. */
export function multiplyMatrices(parent: Matrix6, local: Matrix6): Matrix6 {
  const [pa, pb, pc, pd, pe, pf] = parent;
  const [la, lb, lc, ld, le, lf] = local;
  return [
    pa * la + pc * lb,
    pb * la + pd * lb,
    pa * lc + pc * ld,
    pb * lc + pd * ld,
    pa * le + pc * lf + pe,
    pb * le + pd * lf + pf,
  ];
}

export function transformPdfBox(box: PdfBox, m: Matrix6): PdfBox {
  const [a, b, c, d, e, f] = m;
  const corners: Array<[number, number]> = [
    [box.left, box.bottom],
    [box.right, box.bottom],
    [box.left, box.top],
    [box.right, box.top],
  ];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of corners) {
    const tx = a * x + c * y + e;
    const ty = b * x + d * y + f;
    if (tx < minX) minX = tx;
    if (ty < minY) minY = ty;
    if (tx > maxX) maxX = tx;
    if (ty > maxY) maxY = ty;
  }
  return { left: minX, bottom: minY, right: maxX, top: maxY };
}

export function boxesIntersect(a: PdfBox, b: PdfBox): boolean {
  return a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
}

export function readObjectBoxLocal(
  pdfium: PdfiumModule,
  obj: number,
  boundsPtr: number,
): PdfBox | null {
  if (
    !pdfium._FPDFPageObj_GetBounds(obj, boundsPtr, boundsPtr + 4, boundsPtr + 8, boundsPtr + 12)
  ) {
    return null;
  }
  const b = boundsPtr >> 2;
  return {
    left: pdfium.HEAPF32[b] ?? 0,
    bottom: pdfium.HEAPF32[b + 1] ?? 0,
    right: pdfium.HEAPF32[b + 2] ?? 0,
    top: pdfium.HEAPF32[b + 3] ?? 0,
  };
}

export function readObjectMatrix(
  pdfium: PdfiumModule,
  obj: number,
  matrixPtr: number,
): Matrix6 | null {
  if (typeof pdfium._FPDFPageObj_GetMatrix !== "function") return null;
  if (!pdfium._FPDFPageObj_GetMatrix(obj, matrixPtr)) return null;
  const b = matrixPtr >> 2;
  return [
    pdfium.HEAPF32[b] ?? 1,
    pdfium.HEAPF32[b + 1] ?? 0,
    pdfium.HEAPF32[b + 2] ?? 0,
    pdfium.HEAPF32[b + 3] ?? 1,
    pdfium.HEAPF32[b + 4] ?? 0,
    pdfium.HEAPF32[b + 5] ?? 0,
  ];
}

export function writeObjectMatrix(
  pdfium: PdfiumModule,
  obj: number,
  matrix: Matrix6,
  matrixPtr: number,
): void {
  if (typeof pdfium._FPDFPageObj_SetMatrix === "function") {
    const base = matrixPtr >> 2;
    for (let i = 0; i < 6; i++) pdfium.HEAPF32[base + i] = matrix[i];
    pdfium._FPDFPageObj_SetMatrix(obj, matrixPtr);
    return;
  }
  pdfium._FPDFPageObj_Transform?.(
    obj,
    matrix[0],
    matrix[1],
    matrix[2],
    matrix[3],
    matrix[4],
    matrix[5],
  );
}
