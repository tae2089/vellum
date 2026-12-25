import { VellumError } from "../errors.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { NormalizedRect } from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_TEXT = 1;
const UTF16_DECODER = new TextDecoder("utf-16le");
const ASCII_TYPE1_FONTS = new Set([
  "helvetica",
  "helvetica-bold",
  "helvetica-oblique",
  "helvetica-boldoblique",
  "times-roman",
  "times-bold",
  "times-italic",
  "times-bolditalic",
  "courier",
  "courier-bold",
  "courier-oblique",
  "courier-boldoblique",
]);

function hasNonAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return true;
  }
  return false;
}

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface PdfiumTextEditBindings extends PdfiumModule {
  _FPDFTextObj_GetText?: (
    textObj: number,
    textPage: number,
    bufPtr: number,
    bufLen: number,
  ) => number;
  _FPDFTextObj_GetFontSize?: (textObj: number, sizePtr: number) => number;
  _FPDFText_SetText?: (textObj: number, textPtr: number) => number;
  _FPDFPageObj_NewTextObj?: (doc: number, fontPtr: number, fontSize: number) => number;
  _FPDFPageObj_GetMatrix?: (obj: number, matrixPtr: number) => number;
  _FPDFPageObj_SetMatrix?: (obj: number, matrixPtr: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export interface PdfTextObjectInfo {
  objectIndex: number;
  pageIndex: number;
  text: string;
  rect: NormalizedRect;
  fontSize: number;
  matrix: [number, number, number, number, number, number];
}

export interface ReplaceTextObjectOptions {
  /** Force creating a replacement text object using the fallback font (e.g. missing subset glyphs). */
  forceFallbackFont?: boolean;
  /** Standard PDF font name used when fallback replacement triggers (default: `"Helvetica"`). */
  fallbackFontName?: string;
}

export interface ReplaceTextObjectResult {
  replaced: boolean;
  usedFallbackFont: boolean;
  newObjectIndex: number;
}

function allocUtf16(pdfium: PdfiumModule, value: string): number {
  const ptr = checkedMalloc(pdfium, (value.length + 1) * 2, "content edit utf16");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

function readTextObjString(
  pdfium: PdfiumTextEditBindings,
  textObj: number,
  textPage: number,
): string {
  if (!pdfium._FPDFTextObj_GetText || !textPage) return "";
  const needed = pdfium._FPDFTextObj_GetText(textObj, textPage, 0, 0);
  if (needed <= 2) return "";
  const bufPtr = checkedMalloc(pdfium, needed, "text obj read");
  try {
    pdfium._FPDFTextObj_GetText(textObj, textPage, bufPtr, needed);
    return UTF16_DECODER.decode(pdfium.HEAPU8.subarray(bufPtr, bufPtr + needed - 2));
  } finally {
    pdfium._free(bufPtr);
  }
}

function readMatrix(
  pdfium: PdfiumTextEditBindings,
  obj: number,
  matrixPtr: number,
): [number, number, number, number, number, number] {
  if (!pdfium._FPDFPageObj_GetMatrix?.(obj, matrixPtr)) {
    return [1, 0, 0, 1, 0, 0];
  }
  const base = matrixPtr >> 2;
  return [
    pdfium.HEAPF32[base] ?? 1,
    pdfium.HEAPF32[base + 1] ?? 0,
    pdfium.HEAPF32[base + 2] ?? 0,
    pdfium.HEAPF32[base + 3] ?? 1,
    pdfium.HEAPF32[base + 4] ?? 0,
    pdfium.HEAPF32[base + 5] ?? 0,
  ];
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
 * Enumerates `FPDF_PAGEOBJ_TEXT` objects on a page with normalized bounds, font size,
 * transform matrix, and decoded UTF-16 text.
 */
export function extractPageTextObjects(
  pdfium: PdfiumTextEditBindings,
  docHandle: number,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
): PdfTextObjectInfo[] {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return [];
  const textPage = pdfium._FPDFText_LoadPage(page);
  const boundsPtr = checkedMalloc(pdfium, 16, "text obj bounds");
  const sizePtr = checkedMalloc(pdfium, 4, "text obj font size");
  const matrixPtr = checkedMalloc(pdfium, 24, "text obj matrix");
  const out: PdfTextObjectInfo[] = [];

  try {
    const count = pdfium._FPDFPage_CountObjects(page);
    for (let i = 0; i < count; i++) {
      const obj = pdfium._FPDFPage_GetObject(page, i);
      if (!obj || pdfium._FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) continue;
      if (
        !pdfium._FPDFPageObj_GetBounds(obj, boundsPtr, boundsPtr + 4, boundsPtr + 8, boundsPtr + 12)
      ) {
        continue;
      }
      const fontSize = pdfium._FPDFTextObj_GetFontSize?.(obj, sizePtr)
        ? (pdfium.HEAPF32[sizePtr >> 2] ?? 12)
        : 12;
      out.push({
        objectIndex: i,
        pageIndex,
        text: readTextObjString(pdfium, obj, textPage),
        rect: normalizeBounds(pdfium, page, boundsPtr, pageWidth, pageHeight),
        fontSize,
        matrix: readMatrix(pdfium, obj, matrixPtr),
      });
    }
    return out;
  } finally {
    pdfium._free(matrixPtr);
    pdfium._free(sizePtr);
    pdfium._free(boundsPtr);
    if (textPage) pdfium._FPDFText_ClosePage(textPage);
    pdfium._FPDF_ClosePage(page);
  }
}

function replaceWithFallbackTextObj(
  pdfium: PdfiumTextEditBindings,
  docHandle: number,
  page: number,
  oldObj: number,
  textPtr: number,
  newText: string,
  fontName: string,
): ReplaceTextObjectResult {
  if (!pdfium._FPDFPageObj_NewTextObj || !pdfium._FPDFText_SetText) {
    return { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
  }
  // Standard Type1 fonts cannot encode CJK/non-ASCII glyphs; preserve original object (#400).
  if (hasNonAscii(newText) && ASCII_TYPE1_FONTS.has(fontName.toLowerCase())) {
    return { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
  }
  const sizePtr = checkedMalloc(pdfium, 4, "fallback font size");
  const matrixPtr = checkedMalloc(pdfium, 24, "fallback matrix");
  const fontPtr = allocUtf8Checked(pdfium, fontName, "fallback font name");
  try {
    const fontSize = pdfium._FPDFTextObj_GetFontSize?.(oldObj, sizePtr)
      ? Math.max(1, pdfium.HEAPF32[sizePtr >> 2] ?? 12)
      : 12;
    const matrix = readMatrix(pdfium, oldObj, matrixPtr);
    const replacement = pdfium._FPDFPageObj_NewTextObj(docHandle, fontPtr, fontSize);
    if (!replacement) {
      return { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
    }
    const base = matrixPtr >> 2;
    for (let i = 0; i < 6; i++) {
      pdfium.HEAPF32[base + i] = matrix[i] ?? 0;
    }
    pdfium._FPDFPageObj_SetMatrix?.(replacement, matrixPtr);
    if (!pdfium._FPDFText_SetText(replacement, textPtr)) {
      pdfium._FPDFPageObj_Destroy(replacement);
      return { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
    }
    pdfium._FPDFPage_InsertObject(page, replacement);
    pdfium._FPDFPage_RemoveObject(page, oldObj);
    pdfium._FPDFPageObj_Destroy(oldObj);
    pdfium._FPDFPage_GenerateContent(page);
    return {
      replaced: true,
      usedFallbackFont: true,
      newObjectIndex: Math.max(0, pdfium._FPDFPage_CountObjects(page) - 1),
    };
  } finally {
    pdfium._free(fontPtr);
    pdfium._free(matrixPtr);
    pdfium._free(sizePtr);
  }
}

export function pdfBytesUseType3Font(pdfBytes?: Uint8Array): boolean {
  if (!pdfBytes || pdfBytes.byteLength === 0) return false;
  const latin1 = decodeRawLatin1(pdfBytes);
  return /\/Subtype\s*\/Type3\b/.test(latin1);
}

/**
 * Replaces text in an existing `FPDF_PAGEOBJ_TEXT` object. Falls back to creating a new
 * standard-font text object when a subsetted embedded font rejects the replacement text.
 * Refuses mutation on Type 3 font pages where PDFium's GenerateContent drops glyphs (#532).
 */
export function replacePageTextObject(
  pdfium: PdfiumTextEditBindings,
  docHandle: number,
  pageIndex: number,
  objectIndex: number,
  newText: string,
  options: ReplaceTextObjectOptions = {},
  pdfBytes?: Uint8Array,
): ReplaceTextObjectResult {
  if (pdfBytesUseType3Font(pdfBytes)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot edit text objects directly on a PDF using Type 3 fonts.",
    );
  }
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
  const textPtr = allocUtf16(pdfium, newText);
  try {
    const obj = pdfium._FPDFPage_GetObject(page, objectIndex);
    if (!obj || pdfium._FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) {
      return { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
    }
    if (!options.forceFallbackFont && pdfium._FPDFText_SetText?.(obj, textPtr)) {
      pdfium._FPDFPage_GenerateContent(page);
      return { replaced: true, usedFallbackFont: false, newObjectIndex: objectIndex };
    }
    return replaceWithFallbackTextObj(
      pdfium,
      docHandle,
      page,
      obj,
      textPtr,
      newText,
      options.fallbackFontName ?? "Helvetica",
    );
  } finally {
    pdfium._free(textPtr);
    pdfium._FPDF_ClosePage(page);
  }
}
