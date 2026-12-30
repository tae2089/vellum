import type { PdfBox } from "./pdfium-redaction.js";
import {
  checkBlackBoxPixel,
  isBoxBorderPixel,
  meanWithinLimit,
  resolveBoxBorderParams,
  tryReplaceWithBlackenedJpeg,
} from "./pdfium-redaction-jpeg.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import {
  compositeMaskedImageRedaction,
  hasTransparentOrMaskImage,
} from "./pdfium-redaction-smask.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_BITMAP_BGRA = 4;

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
    return { u: (m.d * dx - m.c * dy) / det, v: (-m.b * dx + m.a * dy) / det };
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
  for (let c = 0; c < bpp; c++) heap[px + c] = bpp === 4 && c === 3 ? 255 : 0;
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

export function verifyBoxPixelsBlack(
  heap: Uint8Array,
  buf: number,
  w: number,
  h: number,
  stride: number,
  bpp: number,
  m: AffineMatrix,
  inv: (x: number, y: number) => { u: number; v: number },
  b: PdfBox,
  maxChTol = 0,
  maxMeanTol = 0,
  borderChTol = maxChTol,
  borderPx = 0,
): boolean {
  const { ix0, ix1, iy0, iy1 } = computePixelBoundsForBox(inv, b, w, h);
  const { bx, by, effectiveBorderTol } = resolveBoxBorderParams(
    inv,
    b,
    w,
    h,
    borderPx,
    maxChTol,
    borderChTol,
  );
  const maxCh = Math.min(3, bpp);
  const stepX = { x: (m.a * bx) / w, y: (m.b * bx) / w };
  const stepY = { x: (m.c * by) / h, y: (m.d * by) / h };
  const s = { all: 0, allN: 0, inner: 0, innerN: 0 };
  for (let y = iy0; y < iy1; y++) {
    for (let x = ix0; x < ix1; x++) {
      const pt = applyMatrix(m, (x + 0.5) / w, 1 - (y + 0.5) / h);
      if (!pointInBox(pt.x, pt.y, b)) continue;
      const border = isBoxBorderPixel(x, y, w, h, bx, pt, stepX, stepY, b, by);
      const px = buf + y * stride + x * bpp;
      const tol = border ? effectiveBorderTol : maxChTol;
      if (!checkBlackBoxPixel(heap, px, maxCh, tol, border, maxMeanTol, s)) return false;
    }
  }
  return (
    meanWithinLimit(s.all, s.allN, maxMeanTol) &&
    meanWithinLimit(s.inner, s.innerN, bx > 0 || by > 0 ? 4 : maxMeanTol)
  );
}

function verifyBlackenedPixels(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  m: AffineMatrix,
  inv: (x: number, y: number) => { u: number; v: number },
  boxes: PdfBox[],
  maxChTol = 0,
  maxMeanTol = 0,
  borderChTol = maxChTol,
  borderPx = 0,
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
      verifyBoxPixelsBlack(
        pdfium.HEAPU8,
        buf,
        w,
        h,
        stride,
        bpp,
        m,
        inv,
        b,
        maxChTol,
        maxMeanTol,
        borderChTol,
        borderPx,
      ),
    );
  } finally {
    pdfium._FPDFBitmap_Destroy(bmp);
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
  docHandle: number,
  obj: number,
  page: number,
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
    const bpp = Math.max(1, Math.floor(stride / w));
    // Verify exact zeros in the uncompressed buffer BEFORE any lossy JPEG re-encoding (#3990).
    const preOk = boxes.every((b) =>
      verifyBoxPixelsBlack(pdfium.HEAPU8, copyPtr, w, h, stride, bpp, mat, inv, b),
    );
    if (!preOk) return "fallback-remove";
    if (
      tryReplaceWithBlackenedJpeg(
        pdfium,
        docHandle,
        obj,
        page,
        copyPtr,
        w,
        h,
        stride,
        bpp,
        mat,
        (candidate) => verifyBlackenedPixels(pdfium, candidate, mat, inv, boxes, 32, 6, 112, 3),
      )
    ) {
      return "redacted";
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
 * (#640), and composites SMask/ImageMask images so transparency stays intact (#657, #693).
 */
export function redactImageObjectWithMatrix(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  page = 0,
  docHandle = 0,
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
    if (hasTransparentOrMaskImage(pdfium, obj, page, docHandle, format, w, h, stride, srcBuf)) {
      return compositeMaskedImageRedaction(
        pdfium,
        page,
        obj,
        objBox,
        boxes,
        (heap, ptr, bw, bh, bStride, m, targetBoxes) => {
          const mInv = invertMatrix(m);
          return mInv
            ? blackenPixelsWithMatrix(heap, ptr, bw, bh, bStride, m, mInv, targetBoxes)
            : 0;
        },
      );
    }
    return redactOpaqueBitmap(
      pdfium,
      docHandle,
      obj,
      page,
      srcBuf,
      w,
      h,
      stride,
      format,
      mat,
      inv,
      boxes,
    );
  } finally {
    pdfium._FPDFBitmap_Destroy(srcBmp);
  }
}
