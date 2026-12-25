import type { PdfBox } from "./pdfium-redaction.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { readPageCropBox } from "./pdfium-redaction-type3.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_BITMAP_BGRA = 4;
const FPDF_BITMAP_GRAY = 1;

export type PartialRedactionOutcome = "redacted" | "untouched" | "fallback-remove";

export interface AffineMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export function readObjMatrix(pdfium: PartialRedactPdfiumModule, obj: number): AffineMatrix | null {
  if (typeof pdfium._FPDFPageObj_GetMatrix !== "function") return null;
  const matPtr = checkedMalloc(pdfium, 24, "redact obj matrix");
  try {
    if (!pdfium._FPDFPageObj_GetMatrix(obj, matPtr)) return null;
    const base = matPtr >> 2;
    return {
      a: pdfium.HEAPF32[base] ?? 0,
      b: pdfium.HEAPF32[base + 1] ?? 0,
      c: pdfium.HEAPF32[base + 2] ?? 0,
      d: pdfium.HEAPF32[base + 3] ?? 0,
      e: pdfium.HEAPF32[base + 4] ?? 0,
      f: pdfium.HEAPF32[base + 5] ?? 0,
    };
  } finally {
    pdfium._free(matPtr);
  }
}

function applyMatrix(m: AffineMatrix, u: number, v: number): { x: number; y: number } {
  return { x: m.a * u + m.c * v + m.e, y: m.b * u + m.d * v + m.f };
}

function invertMatrix(
  m: AffineMatrix,
): ((x: number, y: number) => { u: number; v: number }) | null {
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null;
  return (x: number, y: number) => {
    const dx = x - m.e;
    const dy = y - m.f;
    return {
      u: (m.d * dx - m.c * dy) / det,
      v: (-m.b * dx + m.a * dy) / det,
    };
  };
}

function pointInBox(x: number, y: number, b: PdfBox): boolean {
  return x >= b.left && x <= b.right && y >= b.bottom && y <= b.top;
}

function pixelOverlapsBox(
  m: AffineMatrix,
  px: number,
  py: number,
  w: number,
  h: number,
  b: PdfBox,
): boolean {
  const [u0, u1, v0, v1] = [px / w, (px + 1) / w, 1 - (py + 1) / h, 1 - py / h];
  const pts = [
    applyMatrix(m, u0, v0),
    applyMatrix(m, u1, v0),
    applyMatrix(m, u0, v1),
    applyMatrix(m, u1, v1),
  ];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return (
    Math.min(...xs) < b.right &&
    Math.max(...xs) > b.left &&
    Math.min(...ys) < b.top &&
    Math.max(...ys) > b.bottom
  );
}

function computePixelBoundsForBox(
  inv: (x: number, y: number) => { u: number; v: number },
  b: PdfBox,
  w: number,
  h: number,
): { ix0: number; ix1: number; iy0: number; iy1: number } {
  const corners = [
    inv(b.left, b.bottom),
    inv(b.right, b.bottom),
    inv(b.left, b.top),
    inv(b.right, b.top),
  ];
  const us = corners.map((c) => c.u);
  const vs = corners.map((c) => c.v);
  return {
    ix0: Math.max(0, Math.floor(Math.min(...us) * w) - 1),
    ix1: Math.min(w, Math.ceil(Math.max(...us) * w) + 1),
    iy0: Math.max(0, Math.floor((1 - Math.max(...vs)) * h) - 1),
    iy1: Math.min(h, Math.ceil((1 - Math.min(...vs)) * h) + 1),
  };
}

function fillPixelBlack(heap: Uint8Array, px: number, bpp: number): void {
  for (let c = 0; c < bpp; c++) {
    heap[px + c] = bpp === 4 && c === 3 ? 255 : 0;
  }
}

function blackenPixelsForBox(
  heap: Uint8Array,
  copyPtr: number,
  w: number,
  h: number,
  stride: number,
  bpp: number,
  m: AffineMatrix,
  inv: (x: number, y: number) => { u: number; v: number },
  b: PdfBox,
): number {
  const { ix0, ix1, iy0, iy1 } = computePixelBoundsForBox(inv, b, w, h);
  let touched = 0;
  for (let y = iy0; y < iy1; y++) {
    const rowStart = copyPtr + y * stride;
    for (let x = ix0; x < ix1; x++) {
      if (!pixelOverlapsBox(m, x, y, w, h, b)) continue;
      fillPixelBlack(heap, rowStart + x * bpp, bpp);
      touched += 1;
    }
  }
  return touched;
}

function blackenPixelsWithMatrix(
  heap: Uint8Array,
  copyPtr: number,
  w: number,
  h: number,
  stride: number,
  m: AffineMatrix,
  inv: (x: number, y: number) => { u: number; v: number },
  boxes: PdfBox[],
): number {
  const bpp = Math.max(1, Math.floor(stride / w));
  let touched = 0;
  for (const b of boxes) {
    touched += blackenPixelsForBox(heap, copyPtr, w, h, stride, bpp, m, inv, b);
  }
  return touched;
}

function isPixelBlack(heap: Uint8Array, px: number, maxCh: number): boolean {
  for (let c = 0; c < maxCh; c++) {
    if ((heap[px + c] ?? 0) !== 0) return false;
  }
  return true;
}

function verifyBoxPixelsBlack(
  heap: Uint8Array,
  buf: number,
  w: number,
  h: number,
  stride: number,
  bpp: number,
  m: AffineMatrix,
  inv: (x: number, y: number) => { u: number; v: number },
  b: PdfBox,
): boolean {
  const { ix0, ix1, iy0, iy1 } = computePixelBoundsForBox(inv, b, w, h);
  const maxCh = Math.min(3, bpp);
  for (let y = iy0; y < iy1; y++) {
    for (let x = ix0; x < ix1; x++) {
      const pt = applyMatrix(m, (x + 0.5) / w, 1 - (y + 0.5) / h);
      if (!pointInBox(pt.x, pt.y, b)) continue;
      if (!isPixelBlack(heap, buf + y * stride + x * bpp, maxCh)) return false;
    }
  }
  return true;
}

function verifyBlackenedPixels(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  m: AffineMatrix,
  inv: (x: number, y: number) => { u: number; v: number },
  boxes: PdfBox[],
): boolean {
  const bmp = pdfium._FPDFImageObj_GetBitmap?.(obj) ?? 0;
  if (!bmp) return false;
  try {
    const w = pdfium._FPDFBitmap_GetWidth?.(bmp) ?? 0;
    const h = pdfium._FPDFBitmap_GetHeight?.(bmp) ?? 0;
    const stride = pdfium._FPDFBitmap_GetStride?.(bmp) ?? 0;
    const buf = pdfium._FPDFBitmap_GetBuffer?.(bmp) ?? 0;
    if (w <= 0 || h <= 0 || stride <= 0 || !buf) return false;
    const bpp = Math.max(1, Math.floor(stride / w));
    return boxes.every((b) =>
      verifyBoxPixelsBlack(pdfium.HEAPU8, buf, w, h, stride, bpp, m, inv, b),
    );
  } finally {
    pdfium._FPDFBitmap_Destroy(bmp);
  }
}

function isMaskMetadata(pdfium: PartialRedactPdfiumModule, obj: number, page: number): boolean {
  if (!page || typeof pdfium._FPDFImageObj_GetImageMetadata !== "function") return false;
  const metaPtr = checkedMalloc(pdfium, 28, "img metadata");
  try {
    if (!pdfium._FPDFImageObj_GetImageMetadata(obj, page, metaPtr)) return false;
    const bpp = (pdfium.HEAP32[(metaPtr + 16) >> 2] ?? 0) >>> 0;
    const colorspace = pdfium.HEAP32[(metaPtr + 20) >> 2] ?? -1;
    return bpp === 1 || colorspace === 0;
  } finally {
    pdfium._free(metaPtr);
  }
}

function hasAnyTransparentPixel(
  heap: Uint8Array,
  srcBuf: number,
  w: number,
  h: number,
  stride: number,
): boolean {
  for (let y = 0; y < h; y++) {
    const row = srcBuf + y * stride;
    for (let x = 0; x < w; x++) {
      if ((heap[row + x * 4 + 3] ?? 255) < 255) return true;
    }
  }
  return false;
}

function hasTransparentOrMaskImage(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  page: number,
  format: number,
  w: number,
  h: number,
  stride: number,
  srcBuf: number,
): boolean {
  if (pdfium._FPDFPageObj_HasTransparency?.(obj) === 1 || format === FPDF_BITMAP_GRAY) return true;
  if (isMaskMetadata(pdfium, obj, page)) return true;
  return format === FPDF_BITMAP_BGRA && hasAnyTransparentPixel(pdfium.HEAPU8, srcBuf, w, h, stride);
}

function compositeMaskedImageRedaction(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
): PartialRedactionOutcome {
  if (
    !page ||
    typeof pdfium._FPDF_RenderPageBitmap !== "function" ||
    typeof pdfium._FPDFImageObj_SetMatrix !== "function" ||
    typeof pdfium._FPDFImageObj_SetBitmap !== "function"
  ) {
    return "fallback-remove";
  }
  const [cx0, cy0, cx1, cy1] = readPageCropBox(pdfium, page, {
    pageIndex: 0,
    width: objBox.right,
    height: objBox.top,
    rotation: 0,
  });
  const pageW = Math.max(1, cx1 - cx0);
  const pageH = Math.max(1, cy1 - cy0);
  const objW = Math.max(1, objBox.right - objBox.left);
  const objH = Math.max(1, objBox.top - objBox.bottom);
  const w = Math.max(1, Math.min(2048, Math.round(objW * 2)));
  const h = Math.max(1, Math.min(2048, Math.round(objH * 2)));
  const stride = w * 4;
  const fullPtr = checkedMalloc(pdfium, stride * h, "smask composite bmp");
  const bmp = pdfium._FPDFBitmap_CreateEx(w, h, FPDF_BITMAP_BGRA, fullPtr, stride);
  if (!bmp) {
    pdfium._free(fullPtr);
    return "fallback-remove";
  }
  try {
    const mat: AffineMatrix = { a: objW, b: 0, c: 0, d: objH, e: objBox.left, f: objBox.bottom };
    const inv = invertMatrix(mat);
    if (!inv) return "fallback-remove";
    pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    const scaleX = w / objW;
    const scaleY = h / objH;
    const startX = Math.round(-(objBox.left - cx0) * scaleX);
    const startY = Math.round(-(cy1 - objBox.top) * scaleY);
    // Render without page rotation flag (0) so page coords align with CropBox (cx0..cx1, cy0..cy1).
    const rot = (pdfium._FPDFPage_GetRotation?.(page) ?? 0) & 3;
    const renderRot = (4 - rot) & 3;
    pdfium._FPDF_RenderPageBitmap(
      bmp,
      page,
      startX,
      startY,
      Math.round(pageW * scaleX),
      Math.round(pageH * scaleY),
      renderRot,
      0,
    );
    blackenPixelsWithMatrix(pdfium.HEAPU8, fullPtr, w, h, stride, mat, inv, boxes);
    if (!pdfium._FPDFImageObj_SetBitmap(0, 0, obj, bmp)) return "fallback-remove";
    pdfium._FPDFImageObj_SetMatrix(obj, mat.a, mat.b, mat.c, mat.d, mat.e, mat.f);
    return "redacted";
  } finally {
    pdfium._FPDFBitmap_Destroy(bmp);
    pdfium._free(fullPtr);
  }
}

function hasImageBitmapApis(pdfium: PartialRedactPdfiumModule): boolean {
  return (
    typeof pdfium._FPDFImageObj_GetBitmap === "function" &&
    typeof pdfium._FPDFImageObj_SetBitmap === "function" &&
    typeof pdfium._FPDFBitmap_GetWidth === "function" &&
    typeof pdfium._FPDFBitmap_GetHeight === "function" &&
    typeof pdfium._FPDFBitmap_GetStride === "function" &&
    typeof pdfium._FPDFBitmap_GetBuffer === "function"
  );
}

function redactOpaqueBitmap(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  srcBuf: number,
  w: number,
  h: number,
  stride: number,
  format: number,
  mat: AffineMatrix,
  inv: (x: number, y: number) => { u: number; v: number },
  boxes: PdfBox[],
): PartialRedactionOutcome {
  const totalBytes = stride * h;
  const copyPtr = checkedMalloc(pdfium, totalBytes, "partial redact img copy");
  let newBmp = 0;
  try {
    pdfium.HEAPU8.set(pdfium.HEAPU8.subarray(srcBuf, srcBuf + totalBytes), copyPtr);
    if (blackenPixelsWithMatrix(pdfium.HEAPU8, copyPtr, w, h, stride, mat, inv, boxes) === 0) {
      return "untouched";
    }
    newBmp = pdfium._FPDFBitmap_CreateEx(w, h, format, copyPtr, stride);
    if (!newBmp || pdfium._FPDFImageObj_SetBitmap?.(0, 0, obj, newBmp) !== 1) {
      return "fallback-remove";
    }
    return verifyBlackenedPixels(pdfium, obj, mat, inv, boxes) ? "redacted" : "fallback-remove";
  } finally {
    if (newBmp) pdfium._FPDFBitmap_Destroy(newBmp);
    pdfium._free(copyPtr);
  }
}

/**
 * Redacts overlapping pixels inside an image object using its actual affine CTM
 * (handles flips, 90°/180°/270° rotations, and skews — #640), and composites
 * SMask/ImageMask images so alpha and stamp colors stay intact (#657).
 */
export function redactImageObjectWithMatrix(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  page = 0,
): PartialRedactionOutcome {
  if (!hasImageBitmapApis(pdfium) || objBox.right <= objBox.left || objBox.top <= objBox.bottom) {
    return "fallback-remove";
  }
  const mat = readObjMatrix(pdfium, obj);
  const inv = mat ? invertMatrix(mat) : null;
  const srcBmp = mat && inv ? (pdfium._FPDFImageObj_GetBitmap?.(obj) ?? 0) : 0;
  if (!mat || !inv || !srcBmp) return "fallback-remove";
  try {
    const w = pdfium._FPDFBitmap_GetWidth?.(srcBmp) ?? 0;
    const h = pdfium._FPDFBitmap_GetHeight?.(srcBmp) ?? 0;
    const stride = pdfium._FPDFBitmap_GetStride?.(srcBmp) ?? 0;
    const srcBuf = pdfium._FPDFBitmap_GetBuffer?.(srcBmp) ?? 0;
    const format = pdfium._FPDFBitmap_GetFormat?.(srcBmp) ?? FPDF_BITMAP_BGRA;
    if (w <= 0 || h <= 0 || stride <= 0 || !srcBuf) return "fallback-remove";
    if (hasTransparentOrMaskImage(pdfium, obj, page, format, w, h, stride, srcBuf)) {
      return compositeMaskedImageRedaction(pdfium, page, obj, objBox, boxes);
    }
    return redactOpaqueBitmap(pdfium, obj, srcBuf, w, h, stride, format, mat, inv, boxes);
  } finally {
    pdfium._FPDFBitmap_Destroy(srcBmp);
  }
}
