import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { PageInfo } from "../types.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { collectSurvivingRuns, emitSplitTextRuns } from "./pdfium-redaction-text.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_BITMAP_BGRA = 4;
const FPDF_PAGEOBJ_TEXT = 1;
const FPDF_PAGEOBJ_IMAGE = 3;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface PartialRedactPdfiumModule extends PdfiumModule {
  _FPDFImageObj_GetBitmap?: (imageObj: number) => number;
  _FPDFImageObj_SetBitmap?: (
    pages: number,
    count: number,
    imageObj: number,
    bitmap: number,
  ) => number;
  _FPDFImageObj_SetMatrix?: (
    imageObj: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) => number;
  _FPDFPageObj_NewImageObj?: (doc: number) => number;
  _FPDFBitmap_GetWidth?: (bitmap: number) => number;
  _FPDFBitmap_GetHeight?: (bitmap: number) => number;
  _FPDFBitmap_GetStride?: (bitmap: number) => number;
  _FPDFBitmap_GetBuffer?: (bitmap: number) => number;
  _FPDFBitmap_GetFormat?: (bitmap: number) => number;
  _FPDFTextObj_GetText?: (
    textObj: number,
    textPage: number,
    bufferPtr: number,
    length: number,
  ) => number;
  _FPDFText_SetText?: (textObj: number, textPtr: number) => number;
  _FPDFPageObj_NewTextObj?: (doc: number, fontPtr: number, fontSize: number) => number;
  _FPDFTextObj_GetFontSize?: (textObj: number, sizePtr: number) => number;
  _FPDFPageObj_Transform?: (
    obj: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) => void;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export function hasType3FontInPdf(pdfBytes?: Uint8Array): boolean {
  if (!pdfBytes || pdfBytes.byteLength === 0) return false;
  return /\/Subtype\s*\/Type3\b/.test(decodeRawLatin1(pdfBytes));
}

function boxContains(outer: PdfBox, inner: PdfBox): boolean {
  return (
    outer.left <= inner.left &&
    outer.right >= inner.right &&
    outer.bottom <= inner.bottom &&
    outer.top >= inner.top
  );
}

function allocUtf16Le(pdfium: PdfiumModule, value: string): number {
  const ptr = checkedMalloc(pdfium, (value.length + 1) * 2, "partial redact utf16");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

function blackenBitmapRegions(
  heap: Uint8Array,
  copyPtr: number,
  w: number,
  h: number,
  stride: number,
  objBox: PdfBox,
  boxes: PdfBox[],
): void {
  const objW = objBox.right - objBox.left;
  const objH = objBox.top - objBox.bottom;
  const bpp = Math.max(1, Math.floor(stride / w));
  for (const b of boxes) {
    const ix0 = Math.max(0, Math.floor(((b.left - objBox.left) / objW) * w));
    const ix1 = Math.min(w, Math.ceil(((b.right - objBox.left) / objW) * w));
    // Image bitmap row 0 corresponds to objBox.top (PDF Y axis points up).
    const iy0 = Math.max(0, Math.floor(((objBox.top - b.top) / objH) * h));
    const iy1 = Math.min(h, Math.ceil(((objBox.top - b.bottom) / objH) * h));
    for (let y = iy0; y < iy1; y++) {
      const rowStart = copyPtr + y * stride;
      for (let x = ix0; x < ix1; x++) {
        const px = rowStart + x * bpp;
        for (let c = 0; c < bpp; c++) {
          heap[px + c] = bpp === 4 && c === 3 ? 255 : 0;
        }
      }
    }
  }
}

/**
 * Redacts overlapping pixels inside an image object while preserving all pixels outside
 * the target redaction boxes (#574).
 */
export function redactImageObjectPartially(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
): boolean {
  const hasApis =
    typeof pdfium._FPDFImageObj_GetBitmap === "function" &&
    typeof pdfium._FPDFImageObj_SetBitmap === "function" &&
    typeof pdfium._FPDFBitmap_GetWidth === "function" &&
    typeof pdfium._FPDFBitmap_GetHeight === "function" &&
    typeof pdfium._FPDFBitmap_GetStride === "function" &&
    typeof pdfium._FPDFBitmap_GetBuffer === "function";
  if (!hasApis || boxes.some((b) => boxContains(b, objBox))) return false;
  if (objBox.right <= objBox.left || objBox.top <= objBox.bottom) return false;

  const srcBmp = pdfium._FPDFImageObj_GetBitmap?.(obj) ?? 0;
  if (!srcBmp) return false;
  let newBmp = 0;
  let copyPtr = 0;
  try {
    const w = pdfium._FPDFBitmap_GetWidth?.(srcBmp) ?? 0;
    const h = pdfium._FPDFBitmap_GetHeight?.(srcBmp) ?? 0;
    const stride = pdfium._FPDFBitmap_GetStride?.(srcBmp) ?? 0;
    const srcBuf = pdfium._FPDFBitmap_GetBuffer?.(srcBmp) ?? 0;
    const format = pdfium._FPDFBitmap_GetFormat?.(srcBmp) ?? FPDF_BITMAP_BGRA;
    if (w <= 0 || h <= 0 || stride <= 0 || !srcBuf) return false;
    const totalBytes = stride * h;
    copyPtr = checkedMalloc(pdfium, totalBytes, "partial redact img copy");
    pdfium.HEAPU8.set(pdfium.HEAPU8.subarray(srcBuf, srcBuf + totalBytes), copyPtr);
    blackenBitmapRegions(pdfium.HEAPU8, copyPtr, w, h, stride, objBox, boxes);
    newBmp = pdfium._FPDFBitmap_CreateEx(w, h, format, copyPtr, stride);
    return newBmp ? pdfium._FPDFImageObj_SetBitmap?.(0, 0, obj, newBmp) === 1 : false;
  } finally {
    if (newBmp) pdfium._FPDFBitmap_Destroy(newBmp);
    if (copyPtr) pdfium._free(copyPtr);
    pdfium._FPDFBitmap_Destroy(srcBmp);
  }
}

function readCharCenter(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  index: number,
  charBoxPtr: number,
): { cx: number; cy: number } | null {
  const ok = pdfium._FPDFText_GetCharBox(
    textPage,
    index,
    charBoxPtr,
    charBoxPtr + 8,
    charBoxPtr + 16,
    charBoxPtr + 24,
  );
  if (!ok) return null;
  const b = charBoxPtr >> 3;
  return {
    cx: ((pdfium.HEAPF64[b] ?? 0) + (pdfium.HEAPF64[b + 1] ?? 0)) / 2,
    cy: ((pdfium.HEAPF64[b + 2] ?? 0) + (pdfium.HEAPF64[b + 3] ?? 0)) / 2,
  };
}

function findObjTextStart(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  objText: string,
  objBox: PdfBox,
  charBoxPtr: number,
): number {
  const totalChars = pdfium._FPDFText_CountChars(textPage);
  let pageText = "";
  for (let i = 0; i < totalChars; i++) {
    pageText += String.fromCharCode(pdfium._FPDFText_GetUnicode(textPage, i));
  }
  let searchFrom = 0;
  while (searchFrom <= pageText.length - objText.length) {
    const hit = pageText.indexOf(objText, searchFrom);
    if (hit < 0) return -1;
    const pt = readCharCenter(pdfium, textPage, hit, charBoxPtr);
    if (
      pt &&
      pt.cx >= objBox.left - 2 &&
      pt.cx <= objBox.right + 2 &&
      pt.cy >= objBox.bottom - 2 &&
      pt.cy <= objBox.top + 2
    ) {
      return hit;
    }
    searchFrom = hit + 1;
  }
  return -1;
}

/**
 * Masks only the characters inside `boxes` within a single text object so surviving text
 * (e.g. phone/address on the same line) stays intact at its original coordinates (#574).
 */
export function redactTextObjectPartially(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  docHandle = 0,
  page = 0,
): boolean {
  if (
    !textPage ||
    typeof pdfium._FPDFTextObj_GetText !== "function" ||
    typeof pdfium._FPDFText_SetText !== "function" ||
    boxes.some((b) => boxContains(b, objBox))
  ) {
    return false;
  }
  const byteLen = pdfium._FPDFTextObj_GetText(obj, textPage, 0, 0);
  if (byteLen <= 2) return false;
  const txtBuf = checkedMalloc(pdfium, byteLen, "partial redact obj text");
  const charBoxPtr = checkedMalloc(pdfium, 32, "partial redact char box");
  let maskedPtr = 0;
  try {
    pdfium._FPDFTextObj_GetText(obj, textPage, txtBuf, byteLen);
    const units: number[] = [];
    for (let i = 0; i + 1 < byteLen; i += 2) {
      const code = (pdfium.HEAPU8[txtBuf + i] ?? 0) | ((pdfium.HEAPU8[txtBuf + i + 1] ?? 0) << 8);
      if (code === 0) break;
      units.push(code);
    }
    const objText = String.fromCharCode(...units);
    if (!objText.trim()) return false;
    const startIdx = findObjTextStart(pdfium, textPage, objText, objBox, charBoxPtr);
    if (startIdx < 0) return false;
    const { runs, maskedAll } = collectSurvivingRuns(
      pdfium,
      textPage,
      objText,
      startIdx,
      boxes,
      charBoxPtr,
    );
    if (!maskedAll) return false;
    // Prefer splitting into positioned surviving runs so trailing text never shifts left into redacted box.
    if (page && docHandle && emitSplitTextRuns(pdfium, docHandle, page, obj, runs)) {
      return true;
    }
    maskedPtr = allocUtf16Le(pdfium, maskedAll);
    return pdfium._FPDFText_SetText(obj, maskedPtr) === 1;
  } finally {
    if (maskedPtr) pdfium._free(maskedPtr);
    pdfium._free(charBoxPtr);
    pdfium._free(txtBuf);
  }
}

export function tryPartialObjectRedaction(
  pdfium: PartialRedactPdfiumModule,
  objType: number,
  textPage: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  docHandle = 0,
  page = 0,
): boolean {
  if (objType === FPDF_PAGEOBJ_IMAGE) {
    return redactImageObjectPartially(pdfium, obj, objBox, boxes);
  }
  if (objType === FPDF_PAGEOBJ_TEXT) {
    return redactTextObjectPartially(pdfium, textPage, obj, objBox, boxes, docHandle, page);
  }
  return false;
}

/**
 * Rasterizes a page using Type 3 fonts at ~150 DPI, blacks out only the redacted boxes,
 * and replaces page objects with the redacted raster image so PDFium's `GenerateContent`
 * never silently wipes Type 3 glyphs (#532).
 */
export function redactType3PageViaRaster(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  boxes: PdfBox[],
): number {
  if (
    typeof pdfium._FPDFPageObj_NewImageObj !== "function" ||
    typeof pdfium._FPDFImageObj_SetBitmap !== "function" ||
    typeof pdfium._FPDFImageObj_SetMatrix !== "function"
  ) {
    return 0;
  }
  const scale = 2; // 144 DPI
  const w = Math.max(1, Math.min(2400, Math.round(pageInfo.width * scale)));
  const h = Math.max(1, Math.min(3200, Math.round(pageInfo.height * scale)));
  const stride = w * 4;
  const bufPtr = checkedMalloc(pdfium, stride * h, "type3 redact bitmap");
  const bmp = pdfium._FPDFBitmap_CreateEx(w, h, FPDF_BITMAP_BGRA, bufPtr, stride);
  if (!bmp) {
    pdfium._free(bufPtr);
    return 0;
  }
  try {
    pdfium._FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    pdfium._FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, 0);
    for (const b of boxes) {
      const x0 = Math.max(0, Math.floor((b.left / pageInfo.width) * w));
      const x1 = Math.min(w, Math.ceil((b.right / pageInfo.width) * w));
      const y0 = Math.max(0, Math.floor(((pageInfo.height - b.top) / pageInfo.height) * h));
      const y1 = Math.min(h, Math.ceil(((pageInfo.height - b.bottom) / pageInfo.height) * h));
      if (x1 > x0 && y1 > y0) {
        pdfium._FPDFBitmap_FillRect(bmp, x0, y0, x1 - x0, y1 - y0, 0xff000000);
      }
    }
    const objCount = pdfium._FPDFPage_CountObjects(page);
    for (let i = objCount - 1; i >= 0; i--) {
      const obj = pdfium._FPDFPage_GetObject(page, i);
      if (obj && pdfium._FPDFPage_RemoveObject(page, obj)) pdfium._FPDFPageObj_Destroy(obj);
    }
    const imgObj = pdfium._FPDFPageObj_NewImageObj(docHandle);
    if (!imgObj || !pdfium._FPDFImageObj_SetBitmap(0, 0, imgObj, bmp)) {
      if (imgObj) pdfium._FPDFPageObj_Destroy(imgObj);
      return 0;
    }
    pdfium._FPDFImageObj_SetMatrix(imgObj, pageInfo.width, 0, 0, pageInfo.height, 0, 0);
    pdfium._FPDFPage_InsertObject(page, imgObj);
    return objCount;
  } finally {
    pdfium._FPDFBitmap_Destroy(bmp);
    pdfium._free(bufPtr);
  }
}
