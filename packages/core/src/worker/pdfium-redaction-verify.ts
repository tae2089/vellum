import { VellumError } from "../errors.js";
import { loadPdfBytesHandle } from "./pdfium-page-ops.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { repairDocFormContentsIfNeeded } from "./pdfium-redaction-form-repair.js";
import {
  boxesIntersect,
  IDENTITY_MATRIX,
  type Matrix6,
  multiplyMatrices,
  readObjectBoxLocal,
  readObjectMatrix,
  transformPdfBox,
} from "./pdfium-redaction-geometry.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { readSafeCharBox } from "./pdfium-redaction-text.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_PATH = 2;
const FPDF_PAGEOBJ_IMAGE = 3;
const FPDF_PAGEOBJ_FORM = 5;
const MAX_VERIFY_FORM_DEPTH = 32;

export { IDENTITY_MATRIX, type Matrix6, multiplyMatrices, transformPdfBox };

function hasTextVerifyApis(pdfium: PdfiumModule): boolean {
  return (
    typeof pdfium._FPDFText_LoadPage === "function" &&
    typeof pdfium._FPDFText_CountChars === "function" &&
    typeof pdfium._FPDFText_GetUnicode === "function" &&
    typeof pdfium._FPDFText_GetCharBox === "function"
  );
}

/**
 * Returns true when PDFium supports saving, reopening, and verifying text in saved PDF bytes (#1336).
 */
export function canVerifySavedBytes(pdfium: PdfiumModule): boolean {
  return (
    hasTextVerifyApis(pdfium) &&
    typeof pdfium._FPDF_SaveAsCopy === "function" &&
    typeof pdfium._FPDF_LoadMemDocument === "function" &&
    typeof pdfium._FPDF_CloseDocument === "function" &&
    typeof pdfium.addFunction === "function" &&
    typeof pdfium.removeFunction === "function"
  );
}

/**
 * Verifies that no non-whitespace character center remains inside any redaction box (#572, #1336).
 * Fails closed when `FPDFText_LoadPage` fails or a non-whitespace character box cannot be read.
 */
export function assertNoTextRemainsInBoxes(
  pdfium: PdfiumModule,
  page: number,
  boxes: PdfBox[],
  pageIndex: number,
  strict = false,
): void {
  if (!hasTextVerifyApis(pdfium)) {
    if (strict) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: text inspection APIs are unavailable on page ${pageIndex + 1}.`,
        { details: { pageIndex } },
      );
    }
    return;
  }
  const textPage = pdfium._FPDFText_LoadPage(page);
  if (!textPage) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Redaction verification failed: unable to inspect text on page ${pageIndex + 1}.`,
      { details: { pageIndex } },
    );
  }
  const charBoxPtr = checkedMalloc(pdfium, 48, "redaction verify char box");
  try {
    const count = pdfium._FPDFText_CountChars(textPage);
    if (count < 0) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Redaction verification failed: invalid character count on page ${pageIndex + 1}.`,
        { details: { pageIndex } },
      );
    }
    for (let i = 0; i < count; i++) {
      const code = pdfium._FPDFText_GetUnicode(textPage, i);
      if (code <= 0x20 || /\s/.test(String.fromCodePoint(code))) continue;
      const box = readSafeCharBox(pdfium as PartialRedactPdfiumModule, textPage, i, charBoxPtr);
      if (!box) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Redaction verification failed: unreadable character bounds on page ${pageIndex + 1}.`,
          { details: { pageIndex, charIndex: i } },
        );
      }
      const cx = (box.left + box.right) / 2;
      const cy = (box.bottom + box.top) / 2;
      if (boxes.some((b) => cx >= b.left && cx <= b.right && cy >= b.bottom && cy <= b.top)) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Redaction verification failed: text remained inside masked region on page ${pageIndex + 1}.`,
          { details: { pageIndex } },
        );
      }
    }
  } finally {
    pdfium._free(charBoxPtr);
    pdfium._FPDFText_ClosePage(textPage);
  }
}

function getContainerObject(
  pdfium: PdfiumModule,
  container: number,
  isForm: boolean,
  index: number,
): number {
  return isForm
    ? (pdfium._FPDFFormObj_GetObject?.(container, index) ?? 0)
    : pdfium._FPDFPage_GetObject(container, index);
}

function isNonEmptyForm(pdfium: PdfiumModule, obj: number, objType: number): boolean {
  return objType === FPDF_PAGEOBJ_FORM && (pdfium._FPDFFormObj_CountObjects?.(obj) ?? 0) > 0;
}

function isOutsideGraphicLeaf(
  pdfium: PdfiumModule,
  obj: number,
  objType: number,
  parentMatrix: Matrix6,
  boxes: PdfBox[],
  boundsPtr: number,
): boolean {
  if (objType !== FPDF_PAGEOBJ_PATH && objType !== FPDF_PAGEOBJ_IMAGE) return false;
  const localBox = readObjectBoxLocal(pdfium, obj, boundsPtr);
  if (!localBox) return false;
  const pageBox = transformPdfBox(localBox, parentMatrix);
  return !boxes.some((target) => boxesIntersect(pageBox, target));
}

function walkContainerGraphics(
  pdfium: PdfiumModule,
  container: number,
  isForm: boolean,
  parentMatrix: Matrix6,
  boxes: PdfBox[],
  boundsPtr: number,
  matrixPtr: number,
  depth: number,
  pageIndex: number,
): number {
  if (depth > MAX_VERIFY_FORM_DEPTH) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Redaction verification failed: Form XObject nesting exceeded limit on page ${pageIndex + 1}.`,
      { details: { pageIndex } },
    );
  }
  if (typeof pdfium._FPDFPageObj_GetType !== "function") return 0;
  const count = isForm
    ? (pdfium._FPDFFormObj_CountObjects?.(container) ?? 0)
    : pdfium._FPDFPage_CountObjects(container);
  let outsideGraphics = 0;
  for (let i = 0; i < count; i++) {
    const obj = getContainerObject(pdfium, container, isForm, i);
    if (!obj) continue;
    const objType = pdfium._FPDFPageObj_GetType(obj);
    if (isNonEmptyForm(pdfium, obj, objType)) {
      const formMat = readObjectMatrix(pdfium, obj, matrixPtr) ?? IDENTITY_MATRIX;
      outsideGraphics += walkContainerGraphics(
        pdfium,
        obj,
        true,
        multiplyMatrices(parentMatrix, formMat),
        boxes,
        boundsPtr,
        matrixPtr,
        depth + 1,
        pageIndex,
      );
      continue;
    }
    if (isOutsideGraphicLeaf(pdfium, obj, objType, parentMatrix, boxes, boundsPtr)) {
      outsideGraphics += 1;
    }
  }
  return outsideGraphics;
}

/**
 * Counts leaf path and image objects (including inside nested Form XObjects under `q ... cm ... Q`
 * transforms) whose page-space bounds do not intersect any redaction box (#1336).
 */
export function countUnredactedGraphics(
  pdfium: PdfiumModule,
  page: number,
  boxes: PdfBox[],
  pageIndex = 0,
): number {
  if (typeof pdfium._FPDFPageObj_GetType !== "function") return 0;
  const boundsPtr = checkedMalloc(pdfium, 16, "verify graphics bounds");
  const matrixPtr = checkedMalloc(pdfium, 24, "verify graphics matrix");
  try {
    return walkContainerGraphics(
      pdfium,
      page,
      false,
      IDENTITY_MATRIX,
      boxes,
      boundsPtr,
      matrixPtr,
      0,
      pageIndex,
    );
  } finally {
    pdfium._free(matrixPtr);
    pdfium._free(boundsPtr);
  }
}

export interface SavedPageRedactionExpectation {
  pageIndex: number;
  boxes: PdfBox[];
  preOutsideChars: number;
  preOutsideGraphics: number;
  strictPreservation: boolean;
}

function countOutsideCharsStrict(pdfium: PdfiumModule, page: number, boxes: PdfBox[]): number {
  if (!hasTextVerifyApis(pdfium)) return 0;
  const tp = pdfium._FPDFText_LoadPage(page);
  if (!tp) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Redaction verification failed: unable to inspect text when counting unmasked content.",
    );
  }
  const ptr = checkedMalloc(pdfium, 48, "verify outside chars");
  let count = 0;
  try {
    const total = pdfium._FPDFText_CountChars(tp);
    for (let i = 0; i < total; i++) {
      const code = pdfium._FPDFText_GetUnicode(tp, i);
      if (code <= 0x20 || /\s/.test(String.fromCodePoint(code))) continue;
      const box = readSafeCharBox(pdfium as PartialRedactPdfiumModule, tp, i, ptr);
      if (!box) continue;
      const cx = (box.left + box.right) / 2;
      const cy = (box.bottom + box.top) / 2;
      if (!boxes.some((b) => cx >= b.left && cx <= b.right && cy >= b.bottom && cy <= b.top)) {
        count += 1;
      }
    }
    return count;
  } finally {
    pdfium._free(ptr);
    pdfium._FPDFText_ClosePage(tp);
  }
}

function verifySingleSavedPage(
  pdfium: PdfiumModule,
  savedDoc: number,
  pageCount: number,
  exp: SavedPageRedactionExpectation,
): void {
  if (exp.pageIndex < 0 || exp.pageIndex >= pageCount) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Saved redaction verification failed: page ${exp.pageIndex + 1} missing in saved PDF.`,
      { details: { pageIndex: exp.pageIndex, pageCount } },
    );
  }
  const savedPage = pdfium._FPDF_LoadPage(savedDoc, exp.pageIndex);
  if (!savedPage) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Saved redaction verification failed: unable to open page ${exp.pageIndex + 1}.`,
      { details: { pageIndex: exp.pageIndex } },
    );
  }
  try {
    assertNoTextRemainsInBoxes(pdfium, savedPage, exp.boxes, exp.pageIndex, true);
    const postGraphics = countUnredactedGraphics(pdfium, savedPage, exp.boxes, exp.pageIndex);
    if (!exp.strictPreservation) return;
    const postChars = countOutsideCharsStrict(pdfium, savedPage, exp.boxes);
    if (exp.preOutsideChars > 0 && postChars < exp.preOutsideChars) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Saved redaction verification failed: unmasked text lost on page ${exp.pageIndex + 1} (${postChars}/${exp.preOutsideChars} remained).`,
        { details: { pageIndex: exp.pageIndex, postChars, preChars: exp.preOutsideChars } },
      );
    }
    if (exp.preOutsideGraphics > 0 && postGraphics < exp.preOutsideGraphics) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Saved redaction verification failed: unmasked graphics lost on page ${exp.pageIndex + 1} (${postGraphics}/${exp.preOutsideGraphics} remained).`,
        {
          details: {
            pageIndex: exp.pageIndex,
            postGraphics,
            preGraphics: exp.preOutsideGraphics,
          },
        },
      );
    }
  } finally {
    pdfium._FPDF_ClosePage(savedPage);
  }
}

/**
 * Re-opens `savedBytes` with PDFium and fails closed if any masked region contains text,
 * cannot be inspected, exceeds nested Form XObject depth, or loses unmasked content (#1336).
 */
export function verifySavedRedactionBytes(
  pdfium: PdfiumModule,
  savedBytes: Uint8Array,
  expectations: readonly SavedPageRedactionExpectation[],
  options?: { password?: string },
): void {
  if (expectations.length === 0) return;
  if (!hasTextVerifyApis(pdfium) || typeof pdfium._FPDF_LoadMemDocument !== "function") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Saved redaction verification failed: PDFium inspection APIs are unavailable.",
    );
  }
  if (savedBytes.byteLength === 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Saved redaction verification failed: saved PDF output is empty.",
    );
  }
  let loaded: { docHandle: number; dataPtr: number };
  try {
    loaded = loadPdfBytesHandle(pdfium, savedBytes, options?.password);
  } catch (err) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Saved redaction verification failed: unable to re-open saved PDF (${err instanceof Error ? err.message : String(err)}).`,
      { cause: err },
    );
  }
  try {
    const pageCount = pdfium._FPDF_GetPageCount(loaded.docHandle);
    for (const exp of expectations) {
      verifySingleSavedPage(pdfium, loaded.docHandle, pageCount, exp);
    }
  } finally {
    pdfium._FPDF_CloseDocument(loaded.docHandle);
    pdfium._free(loaded.dataPtr);
  }
}

/**
 * Saves `docHandle` to bytes and re-verifies every modified page against the saved PDF (#1336).
 */
export function verifySavedRedaction(
  pdfium: PdfiumModule,
  docHandle: number,
  expectations: readonly SavedPageRedactionExpectation[],
  options?: { password?: string },
): Uint8Array {
  if (expectations.length === 0) return new Uint8Array(0);
  if (!canVerifySavedBytes(pdfium)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Saved redaction verification failed: PDFium save/reopen APIs are unavailable.",
    );
  }
  let savedBytes: Uint8Array;
  try {
    savedBytes = repairDocFormContentsIfNeeded(
      pdfium,
      docHandle,
      expectations.map((e) => e.pageIndex),
      options?.password,
    );
  } catch (err) {
    if (err instanceof VellumError) throw err;
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Saved redaction verification failed: unable to serialize PDF bytes (${err instanceof Error ? err.message : String(err)}).`,
      { cause: err },
    );
  }
  verifySavedRedactionBytes(pdfium, savedBytes, expectations, options);
  return savedBytes;
}
