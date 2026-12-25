import { VellumError } from "../errors.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { pdfBoxesIntersect } from "./pdfium-redaction.js";
import { redactImageObjectWithMatrix } from "./pdfium-redaction-image.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { redactTextObjectPartially } from "./pdfium-redaction-partial.js";
import { isSimpleStructuralPath } from "./pdfium-redaction-path.js";
import { readSafeCharBox } from "./pdfium-redaction-text.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_TEXT = 1;
const FPDF_PAGEOBJ_PATH = 2;
const FPDF_PAGEOBJ_IMAGE = 3;
const FPDF_PAGEOBJ_FORM = 5;
const MAX_FORM_DEPTH = 32;

export type Matrix6 = [number, number, number, number, number, number];
export const IDENTITY_MATRIX: Matrix6 = [1, 0, 0, 1, 0, 0];

/** Multiplies parent * local in PDF 2D affine form `[a, b, c, d, e, f]`. */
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

function readObjectBoxLocal(pdfium: PdfiumModule, obj: number, boundsPtr: number): PdfBox | null {
  const ok = pdfium._FPDFPageObj_GetBounds(
    obj,
    boundsPtr,
    boundsPtr + 4,
    boundsPtr + 8,
    boundsPtr + 12,
  );
  if (!ok) return null;
  const base = boundsPtr >> 2;
  return {
    left: pdfium.HEAPF32[base],
    bottom: pdfium.HEAPF32[base + 1],
    right: pdfium.HEAPF32[base + 2],
    top: pdfium.HEAPF32[base + 3],
  };
}

function readObjectMatrix(pdfium: PdfiumModule, obj: number, matrixPtr: number): Matrix6 | null {
  if (typeof pdfium._FPDFPageObj_GetMatrix !== "function") return null;
  if (!pdfium._FPDFPageObj_GetMatrix(obj, matrixPtr)) return null;
  const base = matrixPtr >> 2;
  return [
    pdfium.HEAPF32[base],
    pdfium.HEAPF32[base + 1],
    pdfium.HEAPF32[base + 2],
    pdfium.HEAPF32[base + 3],
    pdfium.HEAPF32[base + 4],
    pdfium.HEAPF32[base + 5],
  ];
}

function writeObjectMatrix(
  pdfium: PdfiumModule,
  obj: number,
  matrix: Matrix6,
  matrixPtr: number,
): void {
  if (typeof pdfium._FPDFPageObj_SetMatrix === "function") {
    const base = matrixPtr >> 2;
    for (let i = 0; i < 6; i++) {
      pdfium.HEAPF32[base + i] = matrix[i];
    }
    pdfium._FPDFPageObj_SetMatrix(obj, matrixPtr);
    return;
  }
  if (typeof pdfium._FPDFPageObj_Transform === "function") {
    pdfium._FPDFPageObj_Transform(
      obj,
      matrix[0],
      matrix[1],
      matrix[2],
      matrix[3],
      matrix[4],
      matrix[5],
    );
  }
}

interface LeafEntry {
  ownerForm: number;
  child: number;
  parentMatrix: Matrix6;
  localMatrix: Matrix6 | null;
  pageBox: PdfBox | null;
  hit: boolean;
}

function collectFormLeaves(
  pdfium: PdfiumModule,
  formObj: number,
  parentMatrix: Matrix6,
  boxes: PdfBox[],
  boundsPtr: number,
  matrixPtr: number,
  out: LeafEntry[],
  depth: number,
): void {
  if (depth > MAX_FORM_DEPTH) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Form XObject nesting exceeded safe redaction limit.",
    );
  }
  const count = pdfium._FPDFFormObj_CountObjects(formObj);
  for (let i = 0; i < count; i++) {
    const child = pdfium._FPDFFormObj_GetObject(formObj, i);
    if (!child) continue;
    const isNestedForm = pdfium._FPDFPageObj_GetType(child) === FPDF_PAGEOBJ_FORM;
    if (isNestedForm && pdfium._FPDFFormObj_CountObjects(child) > 0) {
      const childMat = readObjectMatrix(pdfium, child, matrixPtr) ?? IDENTITY_MATRIX;
      collectFormLeaves(
        pdfium,
        child,
        multiplyMatrices(parentMatrix, childMat),
        boxes,
        boundsPtr,
        matrixPtr,
        out,
        depth + 1,
      );
      continue;
    }
    const rawBox = readObjectBoxLocal(pdfium, child, boundsPtr);
    const localMatrix = readObjectMatrix(pdfium, child, matrixPtr);
    const pageBox = rawBox ? transformPdfBox(rawBox, parentMatrix) : null;
    const hit = pageBox ? boxes.some((target) => pdfBoxesIntersect(pageBox, target)) : false;
    out.push({ ownerForm: formObj, child, parentMatrix, localMatrix, pageBox, hit });
  }
}

function formHasClipOrTransparency(pdfium: PdfiumModule, formObj: number): boolean {
  if (pdfium._FPDFPageObj_HasTransparency?.(formObj) === 1) return true;
  const clip = pdfium._FPDFPageObj_GetClipPath?.(formObj);
  return Boolean(clip && (pdfium._FPDFClipPath_CountPaths?.(clip) ?? 0) > 0);
}

function redactHitLeafAction(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  entry: LeafEntry,
  boxes: PdfBox[],
): "keep" | "partial" | "remove" {
  if (!entry.pageBox) return "remove";
  const t = pdfium._FPDFPageObj_GetType(entry.child);
  if (t === FPDF_PAGEOBJ_PATH && isSimpleStructuralPath(pdfium, entry.child, entry.pageBox, boxes))
    return "keep";
  if (t === FPDF_PAGEOBJ_TEXT) {
    const r = redactTextObjectPartially(pdfium, textPage, entry.child, entry.pageBox, boxes, 0, 0);
    return r === "untouched" ? "keep" : r === "redacted" ? "partial" : "remove";
  }
  if (t === FPDF_PAGEOBJ_IMAGE) {
    const r = redactImageObjectWithMatrix(pdfium, entry.child, entry.pageBox, boxes, 0, 0);
    return r === "untouched" ? "keep" : r === "redacted" ? "partial" : "remove";
  }
  return "remove";
}

function hoistSurvivingLeafAt(
  pdfium: PdfiumModule,
  page: number,
  entry: LeafEntry,
  matrixPtr: number,
  insertIndex: number | undefined,
): boolean {
  if (!pdfium._FPDFFormObj_RemoveObject(entry.ownerForm, entry.child)) {
    return false;
  }
  if (typeof pdfium._FPDFPageObj_SetMatrix === "function" && entry.localMatrix) {
    writeObjectMatrix(
      pdfium,
      entry.child,
      multiplyMatrices(entry.parentMatrix, entry.localMatrix),
      matrixPtr,
    );
  } else if (typeof pdfium._FPDFPageObj_Transform === "function") {
    const [a, b, c, d, e, f] = entry.parentMatrix;
    pdfium._FPDFPageObj_Transform(entry.child, a, b, c, d, e, f);
  }
  if (insertIndex !== undefined && typeof pdfium._FPDFPage_InsertObjectAtIndex === "function") {
    pdfium._FPDFPage_InsertObjectAtIndex(page, entry.child, insertIndex);
  } else {
    pdfium._FPDFPage_InsertObject(page, entry.child);
  }
  return true;
}

function redactFormInPlace(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  leaves: readonly LeafEntry[],
  boxes: PdfBox[],
): { removed: number; anyKept: boolean } {
  let removed = 0;
  let anyKept = false;
  for (const leaf of leaves) {
    if (!leaf.hit) {
      anyKept = true;
      continue;
    }
    const action = redactHitLeafAction(pdfium, textPage, leaf, boxes);
    if (action === "keep") {
      anyKept = true;
      continue;
    }
    if (action === "partial") {
      removed += 1;
      anyKept = true;
      continue;
    }
    if (pdfium._FPDFFormObj_RemoveObject(leaf.ownerForm, leaf.child)) {
      pdfium._FPDFPageObj_Destroy(leaf.child);
      removed += 1;
    }
  }
  return { removed, anyKept };
}

function hoistFormLeavesAt(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  formObj: number,
  leaves: readonly LeafEntry[],
  boxes: PdfBox[],
  matrixPtr: number,
  textPage: number,
  formIndex?: number,
): number {
  let removedCount = 0;
  let insertIdx = formIndex;
  for (const leaf of leaves) {
    if (leaf.hit) {
      const action = redactHitLeafAction(pdfium, textPage, leaf, boxes);
      if (action === "remove") {
        removedCount += 1;
        continue;
      }
      if (action === "partial") removedCount += 1;
    }
    if (!hoistSurvivingLeafAt(pdfium, page, leaf, matrixPtr, insertIdx)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to preserve non-redacted object inside Form XObject.",
      );
    }
    if (insertIdx !== undefined) insertIdx += 1;
  }
  if (!pdfium._FPDFPage_RemoveObject(page, formObj)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Failed to remove Form XObject during redaction.",
    );
  }
  pdfium._FPDFPageObj_Destroy(formObj);
  return removedCount;
}

/**
 * Redacts a top-level Form XObject preserving z-order, clip paths, transparency, structural
 * backgrounds, and partial text inside the form (#572, #878).
 */
export function redactFormObject(
  pdfium: PdfiumModule,
  page: number,
  formObj: number,
  boxes: PdfBox[],
  boundsPtr: number,
  formIndex?: number,
  textPage = 0,
): { handled: boolean; removed: number } {
  const childCount = pdfium._FPDFFormObj_CountObjects(formObj);
  if (childCount <= 0) {
    return { handled: false, removed: 0 };
  }
  const matrixPtr = checkedMalloc(pdfium, 24, "form object matrix");
  try {
    const formMatrix = readObjectMatrix(pdfium, formObj, matrixPtr) ?? IDENTITY_MATRIX;
    const leaves: LeafEntry[] = [];
    collectFormLeaves(pdfium, formObj, formMatrix, boxes, boundsPtr, matrixPtr, leaves, 0);
    if (!leaves.some((leaf) => leaf.hit)) {
      return { handled: true, removed: 0 };
    }
    const pMod = pdfium as PartialRedactPdfiumModule;
    // Keep clipped/transparent forms in place so outer & inner clip paths and opacity stay intact (#878).
    if (formHasClipOrTransparency(pdfium, formObj)) {
      const { removed, anyKept } = redactFormInPlace(pMod, textPage, leaves, boxes);
      if (!anyKept && pdfium._FPDFPage_RemoveObject(page, formObj)) {
        pdfium._FPDFPageObj_Destroy(formObj);
      }
      return { handled: true, removed };
    }
    const removedCount = hoistFormLeavesAt(
      pMod,
      page,
      formObj,
      leaves,
      boxes,
      matrixPtr,
      textPage,
      formIndex,
    );
    return { handled: true, removed: removedCount };
  } finally {
    pdfium._free(matrixPtr);
  }
}

/**
 * Verifies after `FPDFPage_GenerateContent` that no non-whitespace character center
 * remains inside any redaction box (#572). Throws `PAGE_OPERATION_FAILED` on leak.
 */
export function assertNoTextRemainsInBoxes(
  pdfium: PdfiumModule,
  page: number,
  boxes: PdfBox[],
  pageIndex: number,
): void {
  if (
    typeof pdfium._FPDFText_LoadPage !== "function" ||
    typeof pdfium._FPDFText_CountChars !== "function" ||
    typeof pdfium._FPDFText_GetUnicode !== "function" ||
    typeof pdfium._FPDFText_GetCharBox !== "function"
  ) {
    return;
  }
  const textPage = pdfium._FPDFText_LoadPage(page);
  if (!textPage) return;
  const charBoxPtr = checkedMalloc(pdfium, 48, "redaction verify char box");
  try {
    const count = pdfium._FPDFText_CountChars(textPage);
    for (let i = 0; i < count; i++) {
      const code = pdfium._FPDFText_GetUnicode(textPage, i);
      if (code <= 0x20) continue;
      if (/\s/.test(String.fromCodePoint(code))) continue;
      const box = readSafeCharBox(pdfium as PartialRedactPdfiumModule, textPage, i, charBoxPtr);
      if (!box) continue;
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
