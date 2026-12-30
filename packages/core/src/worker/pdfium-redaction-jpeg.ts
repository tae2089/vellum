import type { AffineMatrix } from "./pdfium-redaction-image.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import type { VellumCoreModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_COLORSPACE_DEVICEGRAY = 1;
/**
 * Encodings to try in order until the blackened boxes verify (#4008). Plain 4:2:0 is the smallest, but
 * vivid colour next to a box can bleed into it; 4:4:4 with clean black edges (detail 1) stops that.
 */
const JPEG_ATTEMPTS = [
  { detail: 0, quality: 82 },
  { detail: 1, quality: 82 },
  { detail: 1, quality: 88 },
] as const;
/** Gray scans have no colour to bleed, and `detail` changes nothing in them: only try another quality. */
const GRAY_JPEG_ATTEMPTS = [JPEG_ATTEMPTS[0], JPEG_ATTEMPTS[2]] as const;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface JpegPdfiumModule extends PartialRedactPdfiumModule {
  _FPDFImageObj_GetImageFilterCount?: (imageObj: number) => number;
  _FPDFImageObj_GetImageFilter?: (
    imageObj: number,
    index: number,
    bufPtr: number,
    bufLen: number,
  ) => number;
  _FPDFImageObj_LoadJpegFileInline?: (
    pagesPtr: number,
    pageCount: number,
    imageObj: number,
    fileAccessPtr: number,
  ) => number;
  _FPDFPage_InsertObjectAtIndex?: (page: number, pageObj: number, index: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

let activeCore: VellumCoreModule | undefined;

/** Scopes the Rust WASM core module during PDFium redaction so JPEG scans can re-encode (#3990). */
export function withRedactionWasmCore<T>(core: VellumCoreModule | undefined, fn: () => T): T {
  const prev = activeCore;
  activeCore = core;
  try {
    return fn();
  } finally {
    activeCore = prev;
  }
}

export function getActiveRedactionWasmCore(): VellumCoreModule | undefined {
  return activeCore;
}

function readAsciiString(heap: Uint8Array, ptr: number, maxBytes: number): string {
  let end = ptr;
  const limit = ptr + maxBytes;
  while (end < limit && heap[end] !== 0) end++;
  let out = "";
  for (let i = ptr; i < end; i++) out += String.fromCharCode(heap[i] ?? 0);
  return out;
}

/** Returns `true` when the PDFium image object stream uses `/DCTDecode` (JPEG). */
export function isJpegImageObject(pdfium: PartialRedactPdfiumModule, obj: number): boolean {
  const ext = pdfium as JpegPdfiumModule;
  if (
    typeof ext._FPDFImageObj_GetImageFilterCount !== "function" ||
    typeof ext._FPDFImageObj_GetImageFilter !== "function"
  ) {
    return false;
  }
  const count = ext._FPDFImageObj_GetImageFilterCount(obj);
  if (count <= 0) return false;
  const bufSize = 64;
  const bufPtr = checkedMalloc(pdfium, bufSize, "img filter name");
  try {
    for (let i = 0; i < count; i++) {
      const needed = ext._FPDFImageObj_GetImageFilter(obj, i, bufPtr, bufSize);
      if (needed <= 0) continue;
      const name = readAsciiString(pdfium.HEAPU8, bufPtr, Math.min(needed, bufSize));
      if (name === "DCTDecode") return true;
    }
    return false;
  } finally {
    pdfium._free(bufPtr);
  }
}

function isGrayscaleImageMetadata(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  page: number,
  bpp: number,
): boolean {
  if (bpp === 1) return true;
  if (!page || typeof pdfium._FPDFImageObj_GetImageMetadata !== "function") return false;
  const metaPtr = checkedMalloc(pdfium, 28, "img metadata");
  try {
    if (!pdfium._FPDFImageObj_GetImageMetadata(obj, page, metaPtr)) return false;
    const view = new DataView(pdfium.HEAPU8.buffer, pdfium.HEAPU8.byteOffset + metaPtr, 28);
    const bitsPerPixel = view.getUint32(16, true);
    const colorspace = view.getInt32(20, true);
    return colorspace === FPDF_COLORSPACE_DEVICEGRAY || (bitsPerPixel > 0 && bitsPerPixel <= 8);
  } finally {
    pdfium._free(metaPtr);
  }
}

function encodeBlackenedJpeg(
  core: VellumCoreModule,
  pixels: Uint8Array,
  w: number,
  h: number,
  stride: number,
  bpp: number,
  grayscale: boolean,
  detail: number,
  quality: number,
): Uint8Array | null {
  const encodeFn = core._vellum_rs_encode_jpeg;
  const freeBytes = core._vellum_rs_free_bytes;
  if (typeof encodeFn !== "function" || typeof freeBytes !== "function") return null;
  const inPtr = core._malloc(pixels.byteLength);
  const outLenPtr = core._malloc(4);
  if (!inPtr || !outLenPtr) {
    if (inPtr) core._free(inPtr);
    if (outLenPtr) core._free(outLenPtr);
    return null;
  }
  let outPtr = 0;
  try {
    core.HEAPU8.set(pixels, inPtr);
    outPtr = encodeFn(
      inPtr,
      pixels.byteLength,
      w,
      h,
      stride,
      bpp,
      grayscale ? 1 : 0,
      quality,
      detail,
      outLenPtr,
    );
    if (!outPtr) return null;
    const len = new DataView(core.HEAPU8.buffer, core.HEAPU8.byteOffset + outLenPtr, 4).getUint32(
      0,
      true,
    );
    if (len < 4) return null;
    return core.HEAPU8.slice(outPtr, outPtr + len);
  } catch {
    return null;
  } finally {
    if (outPtr) {
      const len = new DataView(core.HEAPU8.buffer, core.HEAPU8.byteOffset + outLenPtr, 4).getUint32(
        0,
        true,
      );
      freeBytes(outPtr, len);
    }
    core._free(outLenPtr);
    core._free(inPtr);
  }
}

function findObjectIndex(pdfium: PartialRedactPdfiumModule, page: number, obj: number): number {
  const count = pdfium._FPDFPage_CountObjects(page);
  for (let i = 0; i < count; i++) {
    if (pdfium._FPDFPage_GetObject(page, i) === obj) return i;
  }
  return -1;
}

function loadJpegIntoFreshImageObj(
  pdfium: JpegPdfiumModule,
  docHandle: number,
  page: number,
  targetObj: number,
  jpeg: Uint8Array,
  mat: AffineMatrix,
  verifyFn: (candidateObj: number) => boolean,
): boolean {
  if (
    typeof pdfium._FPDFImageObj_LoadJpegFileInline !== "function" ||
    typeof pdfium._FPDFPageObj_NewImageObj !== "function" ||
    typeof pdfium._FPDFImageObj_SetMatrix !== "function" ||
    typeof pdfium.addFunction !== "function" ||
    typeof pdfium.removeFunction !== "function"
  ) {
    return false;
  }
  const idx = findObjectIndex(pdfium, page, targetObj);
  if (idx < 0) return false;
  const freshObj = pdfium._FPDFPageObj_NewImageObj(docHandle);
  if (!freshObj) return false;
  const accessPtr = checkedMalloc(pdfium, 12, "jpeg file access");
  let getBlockPtr = 0;
  let inserted = false;
  try {
    getBlockPtr = pdfium.addFunction((_param: number, pos: number, pBuf: number, size: number) => {
      if (pos < 0 || size < 0 || pos + size > jpeg.byteLength) return 0;
      pdfium.HEAPU8.set(jpeg.subarray(pos, pos + size), pBuf);
      return 1;
    }, "iiiii");
    const accessView = new DataView(pdfium.HEAPU8.buffer, pdfium.HEAPU8.byteOffset + accessPtr, 12);
    accessView.setUint32(0, jpeg.byteLength, true);
    accessView.setUint32(4, getBlockPtr, true);
    accessView.setUint32(8, 0, true);
    // Load into a brand-new image object with pagesPtr=0 so PDFium never mutates a shared XObject (#3990).
    if (pdfium._FPDFImageObj_LoadJpegFileInline(0, 0, freshObj, accessPtr) !== 1) {
      return false;
    }
    pdfium._FPDFImageObj_SetMatrix(freshObj, mat.a, mat.b, mat.c, mat.d, mat.e, mat.f);
    if (!verifyFn(freshObj)) return false;
    if (typeof pdfium._FPDFPage_InsertObjectAtIndex === "function") {
      inserted = pdfium._FPDFPage_InsertObjectAtIndex(page, freshObj, idx) === 1;
    }
    if (!inserted) {
      pdfium._FPDFPage_InsertObject(page, freshObj);
      inserted = true;
    }
    if (pdfium._FPDFPage_RemoveObject(page, targetObj)) {
      pdfium._FPDFPageObj_Destroy(targetObj);
    }
    return true;
  } catch {
    return false;
  } finally {
    if (!inserted) pdfium._FPDFPageObj_Destroy(freshObj);
    if (getBlockPtr) pdfium.removeFunction(getBlockPtr);
    pdfium._free(accessPtr);
  }
}

/**
 * Re-encodes an already-blackened bitmap back to baseline JPEG and swaps in a brand-new PDFium
 * image object so scanned PDFs retain `/DCTDecode` size (~1x) without mutating shared XObjects (#3990).
 * Returns `false` if unavailable or encoding/loading/verification fails (caller falls back to lossless RGB).
 */
export function tryReplaceWithBlackenedJpeg(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  obj: number,
  page: number,
  copyPtr: number,
  w: number,
  h: number,
  stride: number,
  bpp: number,
  mat: AffineMatrix,
  verifyFn: (candidateObj: number) => boolean,
): boolean {
  const core = activeCore;
  if (!core || !docHandle || !page || (bpp !== 1 && bpp !== 3 && bpp !== 4)) return false;
  if (!isJpegImageObject(pdfium, obj)) return false;
  const grayscale = isGrayscaleImageMetadata(pdfium, obj, page, bpp);
  for (const { detail, quality } of grayscale ? GRAY_JPEG_ATTEMPTS : JPEG_ATTEMPTS) {
    // Take a new view each time: checking an attempt can grow PDFium's memory, which detaches old views.
    const pixels = pdfium.HEAPU8.subarray(copyPtr, copyPtr + stride * h);
    const jpeg = encodeBlackenedJpeg(core, pixels, w, h, stride, bpp, grayscale, detail, quality);
    if (!jpeg) return false;
    if (
      loadJpegIntoFreshImageObj(
        pdfium as JpegPdfiumModule,
        docHandle,
        page,
        obj,
        jpeg,
        mat,
        verifyFn,
      )
    )
      return true;
  }
  return false;
}

function boxPtIn(
  x: number,
  y: number,
  b: { left: number; bottom: number; right: number; top: number },
): boolean {
  return x >= b.left && x <= b.right && y >= b.bottom && y <= b.top;
}

/** True when pixel `(x, y)` lies within `(borderPxX, borderPxY)` of any 8-neighbor exterior edge of box `b` (#3990, #4037). */
export function isBoxBorderPixel(
  x: number,
  y: number,
  w: number,
  h: number,
  borderPxX: number,
  pt: { x: number; y: number },
  stepX: { x: number; y: number },
  stepY: { x: number; y: number },
  b: { left: number; bottom: number; right: number; top: number },
  borderPxY = borderPxX,
): boolean {
  if (borderPxX <= 0 && borderPxY <= 0) return false;
  const inX = (dx: number) =>
    dx === 0 || (borderPxX > 0 && (dx < 0 ? x >= borderPxX : x + borderPxX < w));
  const inY = (dy: number) =>
    dy === 0 || (borderPxY > 0 && (dy < 0 ? y >= borderPxY : y + borderPxY < h));
  const hit = (dx: number, dy: number) =>
    inX(dx) &&
    inY(dy) &&
    !boxPtIn(pt.x + dx * stepX.x - dy * stepY.x, pt.y + dx * stepX.y - dy * stepY.y, b);
  return (
    hit(-1, 0) ||
    hit(1, 0) ||
    hit(0, -1) ||
    hit(0, 1) ||
    hit(-1, -1) ||
    hit(1, -1) ||
    hit(-1, 1) ||
    hit(1, 1)
  );
}

function resolveAxisBorderPx(span: number, borderPx: number): number {
  if (borderPx <= 0 || span <= 2) return 0;
  return Math.min(borderPx, Math.floor((span - 1) / 2));
}

/** Computes per-axis border thickness and effective tolerance from clamped visible spans (#4037). */
export function resolveBoxBorderParams(
  inv: (x: number, y: number) => { u: number; v: number },
  b: { left: number; bottom: number; right: number; top: number },
  w: number,
  h: number,
  borderPx: number,
  maxChTol: number,
  borderChTol: number,
): { bx: number; by: number; effectiveBorderTol: number } {
  const pts = [
    inv(b.left, b.bottom),
    inv(b.right, b.bottom),
    inv(b.left, b.top),
    inv(b.right, b.top),
  ];
  const us = pts.map((c) => Math.max(0, Math.min(1, c.u)));
  const vs = pts.map((c) => Math.max(0, Math.min(1, c.v)));
  const spanX = Math.round((Math.max(...us) - Math.min(...us)) * w);
  const spanY = Math.round((Math.max(...vs) - Math.min(...vs)) * h);
  const bx = resolveAxisBorderPx(spanX, borderPx);
  const by = resolveAxisBorderPx(spanY, borderPx);
  const thin = spanX <= 2 || spanY <= 2;
  const effectiveBorderTol = thin
    ? borderPx > 0
      ? Math.min(borderChTol, 64)
      : maxChTol
    : borderChTol;
  return { bx, by, effectiveBorderTol };
}

export function meanWithinLimit(sum: number, count: number, limit: number): boolean {
  return limit <= 0 || count === 0 || sum / count <= limit;
}

export function checkBlackBoxPixel(
  heap: Uint8Array,
  px: number,
  maxCh: number,
  tol: number,
  border: boolean,
  maxMeanTol: number,
  s: { all: number; allN: number; inner: number; innerN: number },
): boolean {
  let chSum = 0;
  for (let c = 0; c < maxCh; c++) {
    const val = heap[px + c] ?? 0;
    if (val > tol) return false;
    chSum += val;
  }
  if (maxMeanTol <= 0) return true;
  s.all += chSum;
  s.allN += maxCh;
  if (!border) {
    s.inner += chSum;
    s.innerN += maxCh;
  }
  return true;
}
