import type { PdfBox } from "./pdfium-redaction.js";
import {
  type PartialRedactionOutcome,
  redactImageObjectWithMatrix,
} from "./pdfium-redaction-image.js";
import { collectSurvivingRuns, emitSplitTextRuns } from "./pdfium-redaction-text.js";
import {
  getType3PlacementMatrix,
  hasType3FontInPdf,
  pageUsesType3Font,
  redactType3PageViaRaster,
} from "./pdfium-redaction-type3.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_TEXT = 1;
const FPDF_PAGEOBJ_IMAGE = 3;

export {
  getType3PlacementMatrix,
  hasType3FontInPdf,
  type PartialRedactionOutcome,
  pageUsesType3Font,
  redactType3PageViaRaster,
};

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface PartialRedactPdfiumModule extends PdfiumModule {
  _FPDFImageObj_GetBitmap?: (imageObj: number) => number;
  _FPDFImageObj_GetRenderedBitmap?: (doc: number, page: number, imageObj: number) => number;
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
  _FPDFImageObj_GetImageMetadata?: (imageObj: number, page: number, metaPtr: number) => number;
  _FPDFPageObj_HasTransparency?: (obj: number) => number;
  _FPDFPageObj_GetFillColor?: (
    obj: number,
    rPtr: number,
    gPtr: number,
    bPtr: number,
    aPtr: number,
  ) => number;
  _FPDFPageObj_NewImageObj?: (doc: number) => number;
  _FPDFPageObj_CreateTextObj?: (doc: number, font: number, fontSize: number) => number;
  _FPDFTextObj_GetFont?: (textObj: number) => number;
  _FPDFText_GetCharOrigin?: (textPage: number, index: number, xPtr: number, yPtr: number) => number;
  _FPDFPage_GetCropBox?: (
    page: number,
    leftPtr: number,
    bottomPtr: number,
    rightPtr: number,
    topPtr: number,
  ) => number;
  _FPDFPage_GetMediaBox?: (
    page: number,
    leftPtr: number,
    bottomPtr: number,
    rightPtr: number,
    topPtr: number,
  ) => number;
  _FPDF_PageToDevice?: (
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    pageX: number,
    pageY: number,
    deviceXPtr: number,
    deviceYPtr: number,
  ) => number;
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
 * stays intact at its original coordinates (#574, #643, #644, #652).
 */
export function redactTextObjectPartially(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  docHandle = 0,
  page = 0,
): PartialRedactionOutcome {
  if (
    !textPage ||
    typeof pdfium._FPDFTextObj_GetText !== "function" ||
    typeof pdfium._FPDFText_SetText !== "function" ||
    boxes.some((b) => boxContains(b, objBox))
  ) {
    return "fallback-remove";
  }
  const byteLen = pdfium._FPDFTextObj_GetText(obj, textPage, 0, 0);
  if (byteLen <= 2) return "untouched";
  const txtBuf = checkedMalloc(pdfium, byteLen, "partial redact obj text");
  // Allocate 48 bytes: 32 for charBox (4×f64) + 16 for charOrigin (2×f64).
  const charBoxPtr = checkedMalloc(pdfium, 48, "partial redact char box");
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
    if (!objText.trim()) return "untouched";
    const startIdx = findObjTextStart(pdfium, textPage, objText, objBox, charBoxPtr);
    if (startIdx < 0) return "fallback-remove";
    const { runs, maskedCount, maskedAll } = collectSurvivingRuns(
      pdfium,
      textPage,
      objText,
      startIdx,
      boxes,
      charBoxPtr,
    );
    if (maskedCount === 0) return "untouched";
    if (!maskedAll) return "fallback-remove";
    if (page && docHandle && emitSplitTextRuns(pdfium, docHandle, page, obj, runs)) {
      return "redacted";
    }
    maskedPtr = allocUtf16Le(pdfium, maskedAll);
    return pdfium._FPDFText_SetText(obj, maskedPtr) === 1 ? "redacted" : "fallback-remove";
  } finally {
    if (maskedPtr) pdfium._free(maskedPtr);
    pdfium._free(charBoxPtr);
    pdfium._free(txtBuf);
  }
}

export function redactImageObjectPartially(
  pdfium: PartialRedactPdfiumModule,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  page = 0,
): boolean {
  return redactImageObjectWithMatrix(pdfium, obj, objBox, boxes, page) === "redacted";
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
): PartialRedactionOutcome {
  if (objType === FPDF_PAGEOBJ_IMAGE) {
    return redactImageObjectWithMatrix(pdfium, obj, objBox, boxes, page, docHandle);
  }
  if (objType === FPDF_PAGEOBJ_TEXT) {
    return redactTextObjectPartially(pdfium, textPage, obj, objBox, boxes, docHandle, page);
  }
  return "fallback-remove";
}
