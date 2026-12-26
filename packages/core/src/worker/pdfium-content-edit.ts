import { VellumError } from "../errors.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { NormalizedRect } from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import { copyTextStyle, type PdfiumTextStyleBindings } from "./pdfium-text-style.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc, withWasmBuffers } from "./wasm-memory.js";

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
export interface PdfiumTextEditBindings extends PdfiumModule, PdfiumTextStyleBindings {
  _FPDFTextObj_GetFont?: (textObj: number) => number;
  _FPDFFont_GetGlyphWidth?: (font: number, unicode: number, size: number, width: number) => number;
  _FPDFFont_GetGlyphPath?: (font: number, unicode: number, size: number) => number;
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
  /** False if the complete input could not be represented. Check before updating host state. */
  replaced: boolean;
  usedFallbackFont: boolean;
  newObjectIndex: number;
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

function unchanged(): ReplaceTextObjectResult {
  return { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
}

// SetText silently skips unencodable characters. Glyph width uses the same Unicode
// mapping, but reports failure per character. Check before mutating either object.
function coversText(pdfium: PdfiumTextEditBindings, obj: number, text: string): boolean {
  const font = pdfium._FPDFTextObj_GetFont?.(obj);
  if (!font || !text) return false;
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const width = malloc(4, "glyph width");
    for (const char of new Set(text)) {
      const code = char.charCodeAt(0);
      // The prebuilt WASM setter consumes NUL-terminated UTF-16 code units.
      if (code < 32 || (code >= 0xd800 && code <= 0xdfff)) return false;
      if (!pdfium._FPDFFont_GetGlyphWidth?.(font, code, 12, width)) return false;
      if (!/\s/u.test(char) && !pdfium._FPDFFont_GetGlyphPath?.(font, code, 12)) return false;
    }
    return true;
  });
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
  // Standard Type1 fallbacks cannot reliably encode non-ASCII glyphs (#400).
  if (hasNonAscii(newText) && ASCII_TYPE1_FONTS.has(fontName.toLowerCase())) return unchanged();
  return withWasmBuffers(pdfium, ({ malloc, utf8 }) => {
    const sizePtr = malloc(4, "fallback font size");
    const matrixPtr = malloc(24, "fallback matrix");
    const fontPtr = utf8(fontName, "fallback font name");
    if (
      !pdfium._FPDFTextObj_GetFontSize?.(oldObj, sizePtr) ||
      !pdfium._FPDFPageObj_GetMatrix?.(oldObj, matrixPtr)
    )
      return unchanged();
    const fontSize = pdfium.HEAPF32[sizePtr >> 2];
    if (!fontSize || !Number.isFinite(fontSize) || fontSize < 0) return unchanged();
    const replacement = pdfium._FPDFPageObj_NewTextObj?.(docHandle, fontPtr, fontSize);
    if (!replacement) return unchanged();
    let detached = true;
    try {
      if (
        !coversText(pdfium, replacement, newText) ||
        !pdfium._FPDFPageObj_SetMatrix?.(replacement, matrixPtr) ||
        !copyTextStyle(pdfium, oldObj, replacement) ||
        !pdfium._FPDFText_SetText?.(replacement, textPtr)
      )
        return unchanged();
      // Insert transfers ownership, even on failure. Keep the original until the new
      // object is on the page. This build has no return value for InsertObject.
      const count = pdfium._FPDFPage_CountObjects(page);
      pdfium._FPDFPage_InsertObject(page, replacement);
      detached = false;
      if (pdfium._FPDFPage_CountObjects(page) !== count + 1) return unchanged();
      if (!pdfium._FPDFPage_RemoveObject(page, oldObj)) {
        detached = !!pdfium._FPDFPage_RemoveObject(page, replacement);
        return unchanged();
      }
      pdfium._FPDFPageObj_Destroy(oldObj);
      return generateContent(pdfium, page, count - 1, true);
    } finally {
      if (detached) pdfium._FPDFPageObj_Destroy(replacement);
    }
  });
}

function generateContent(
  pdfium: PdfiumTextEditBindings,
  page: number,
  newObjectIndex: number,
  usedFallbackFont: boolean,
): ReplaceTextObjectResult {
  if (!pdfium._FPDFPage_GenerateContent(page)) return unchanged();
  return { replaced: true, usedFallbackFont, newObjectIndex };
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
  if (!page) return unchanged();
  try {
    const obj = pdfium._FPDFPage_GetObject(page, objectIndex);
    if (!obj || pdfium._FPDFPageObj_GetType(obj) !== FPDF_PAGEOBJ_TEXT) return unchanged();
    return withWasmBuffers(pdfium, ({ utf16 }) => {
      const textPtr = utf16(newText, "content edit utf16");
      if (
        !options.forceFallbackFont &&
        coversText(pdfium, obj, newText) &&
        pdfium._FPDFText_SetText?.(obj, textPtr)
      ) {
        return generateContent(pdfium, page, objectIndex, false);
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
    });
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
}
