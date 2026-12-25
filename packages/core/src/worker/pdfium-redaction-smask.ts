import type { PdfBox } from "./pdfium-redaction.js";
import type { AffineMatrix, PartialRedactionOutcome } from "./pdfium-redaction-image.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { readPageCropBox } from "./pdfium-redaction-type3.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_BITMAP_BGRA = 4;

function isMaskMetadata(pdfium: PartialRedactPdfiumModule, obj: number, page: number): boolean {
  if (!page || typeof pdfium._FPDFImageObj_GetImageMetadata !== "function") return false;
  const metaPtr = checkedMalloc(pdfium, 28, "img metadata");
  try {
    if (!pdfium._FPDFImageObj_GetImageMetadata(obj, page, metaPtr)) return false;
    const colorspace = pdfium.HEAP32[(metaPtr + 20) >> 2] ?? -1;
    // Only stencil ImageMasks (colorspace === 0) require compositing; opaque 1-bit scans stay native (#702).
    return colorspace === 0;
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

function hasRenderedSmaskAlpha(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  obj: number,
): boolean {
  if (!docHandle || !page || typeof pdfium._FPDFImageObj_GetRenderedBitmap !== "function") {
    return false;
  }
  const rendered = pdfium._FPDFImageObj_GetRenderedBitmap(docHandle, page, obj);
  if (!rendered) return false;
  try {
    const rw = pdfium._FPDFBitmap_GetWidth?.(rendered) ?? 0;
    const rh = pdfium._FPDFBitmap_GetHeight?.(rendered) ?? 0;
    const rStride = pdfium._FPDFBitmap_GetStride?.(rendered) ?? 0;
    const rBuf = pdfium._FPDFBitmap_GetBuffer?.(rendered) ?? 0;
    const rFmt = pdfium._FPDFBitmap_GetFormat?.(rendered) ?? FPDF_BITMAP_BGRA;
    return rFmt === FPDF_BITMAP_BGRA && rw > 0 && rh > 0 && rStride > 0 && rBuf > 0
      ? hasAnyTransparentPixel(pdfium.HEAPU8, rBuf, rw, rh, rStride)
      : false;
  } finally {
    pdfium._FPDFBitmap_Destroy(rendered);
  }
}

/** Detects SMask, ImageMask, stencil, and alpha-channel images reliably (#657, #693). */
export function hasTransparentOrMaskImage(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  page: number,
  docHandle: number,
  format: number,
  w: number,
  h: number,
  stride: number,
  srcBuf: number,
): boolean {
  if (pdfium._FPDFPageObj_HasTransparency?.(obj) === 1) return true;
  if (isMaskMetadata(pdfium, obj, page)) return true;
  if (format === FPDF_BITMAP_BGRA && hasAnyTransparentPixel(pdfium.HEAPU8, srcBuf, w, h, stride)) {
    return true;
  }
  return hasRenderedSmaskAlpha(pdfium, docHandle, page, obj);
}

/** Composites the page region behind an SMask/ImageMask image before blacking out target boxes (#657, #693). */
export function compositeMaskedImageRedaction(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  blackenFn: (
    heap: Uint8Array,
    copyPtr: number,
    w: number,
    h: number,
    stride: number,
    m: AffineMatrix,
    boxes: PdfBox[],
  ) => number,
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
  let targetW = Math.round(objW * 2);
  let targetH = Math.round(objH * 2);
  const sizeFn = (
    pdfium as PartialRedactPdfiumModule & {
      // biome-ignore lint/style/useNamingConvention: External PDFium C ABI symbol
      _FPDFImageObj_GetImagePixelSize?: (o: number, wPtr: number, hPtr: number) => number;
    }
  )._FPDFImageObj_GetImagePixelSize;
  if (typeof sizeFn === "function") {
    const sp = checkedMalloc(pdfium, 8, "smask native size");
    try {
      if (sizeFn(obj, sp, sp + 4)) {
        const nw = (pdfium.HEAP32[sp >> 2] ?? 0) >>> 0;
        const nh = (pdfium.HEAP32[(sp + 4) >> 2] ?? 0) >>> 0;
        if (nw > targetW) targetW = nw;
        if (nh > targetH) targetH = nh;
      }
    } finally {
      pdfium._free(sp);
    }
  }
  const w = Math.max(1, Math.min(4096, targetW));
  const h = Math.max(1, Math.min(4096, targetH));
  const stride = w * 4;
  const fullPtr = checkedMalloc(pdfium, stride * h, "smask composite bmp");
  const bmp = pdfium._FPDFBitmap_CreateEx(w, h, FPDF_BITMAP_BGRA, fullPtr, stride);
  if (!bmp) {
    pdfium._free(fullPtr);
    return "fallback-remove";
  }
  try {
    const mat: AffineMatrix = { a: objW, b: 0, c: 0, d: objH, e: objBox.left, f: objBox.bottom };
    pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    const scaleX = w / objW;
    const scaleY = h / objH;
    const startX = Math.round(-(objBox.left - cx0) * scaleX);
    const startY = Math.round(-(cy1 - objBox.top) * scaleY);
    const rot = (pdfium._FPDFPage_GetRotation?.(page) ?? 0) & 3;
    pdfium._FPDF_RenderPageBitmap(
      bmp,
      page,
      startX,
      startY,
      Math.round(pageW * scaleX),
      Math.round(pageH * scaleY),
      (4 - rot) & 3,
      0,
    );
    blackenFn(pdfium.HEAPU8, fullPtr, w, h, stride, mat, boxes);
    if (!pdfium._FPDFImageObj_SetBitmap(0, 0, obj, bmp)) return "fallback-remove";
    pdfium._FPDFImageObj_SetMatrix(obj, mat.a, mat.b, mat.c, mat.d, mat.e, mat.f);
    return "redacted";
  } finally {
    pdfium._FPDFBitmap_Destroy(bmp);
    pdfium._free(fullPtr);
  }
}
