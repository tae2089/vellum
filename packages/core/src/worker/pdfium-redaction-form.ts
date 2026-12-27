import { VellumError } from "../errors.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { pdfBoxesIntersect } from "./pdfium-redaction.js";
import {
  IDENTITY_MATRIX,
  type Matrix6,
  multiplyMatrices,
  readObjectBoxLocal,
  readObjectMatrix,
  transformPdfBox,
  writeObjectMatrix,
} from "./pdfium-redaction-geometry.js";
import { redactImageObjectWithMatrix } from "./pdfium-redaction-image.js";
import type {
  PageTextCache,
  PartialRedactPdfiumModule,
  PrecomputedTextPlan,
} from "./pdfium-redaction-partial.js";
import { redactTextObjectPartiallyDetailed } from "./pdfium-redaction-partial.js";
import { isSimpleStructuralPath } from "./pdfium-redaction-path.js";
import { assertNoTextRemainsInBoxes } from "./pdfium-redaction-verify.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_TEXT = 1;
const FPDF_PAGEOBJ_PATH = 2;
const FPDF_PAGEOBJ_IMAGE = 3;
const FPDF_PAGEOBJ_FORM = 5;
const MAX_FORM_DEPTH = 32;

export {
  assertNoTextRemainsInBoxes,
  IDENTITY_MATRIX,
  type Matrix6,
  multiplyMatrices,
  transformPdfBox,
};

interface LeafEntry {
  ownerForm: number;
  child: number;
  parentMatrix: Matrix6;
  localMatrix: Matrix6 | null;
  pageBox: PdfBox | null;
  hit: boolean;
}

function formHasClipOrTransparency(pdfium: PdfiumModule, formObj: number): boolean {
  if (pdfium._FPDFPageObj_HasTransparency?.(formObj) === 1) return true;
  const clip = pdfium._FPDFPageObj_GetClipPath?.(formObj);
  return Boolean(clip && (pdfium._FPDFClipPath_CountPaths?.(clip) ?? 0) > 0);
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
): boolean {
  if (depth > MAX_FORM_DEPTH) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Form XObject nesting exceeded safe redaction limit.",
    );
  }
  let hasClipOrAlpha = formHasClipOrTransparency(pdfium, formObj);
  const count = pdfium._FPDFFormObj_CountObjects(formObj);
  for (let i = 0; i < count; i++) {
    const child = pdfium._FPDFFormObj_GetObject(formObj, i);
    if (!child) continue;
    const isNestedForm = pdfium._FPDFPageObj_GetType(child) === FPDF_PAGEOBJ_FORM;
    if (isNestedForm && pdfium._FPDFFormObj_CountObjects(child) > 0) {
      const childMat = readObjectMatrix(pdfium, child, matrixPtr) ?? IDENTITY_MATRIX;
      const nestedFlag = collectFormLeaves(
        pdfium,
        child,
        multiplyMatrices(parentMatrix, childMat),
        boxes,
        boundsPtr,
        matrixPtr,
        out,
        depth + 1,
      );
      if (nestedFlag) hasClipOrAlpha = true;
      continue;
    }
    const rawBox = readObjectBoxLocal(pdfium, child, boundsPtr);
    const localMatrix = readObjectMatrix(pdfium, child, matrixPtr);
    const pageBox = rawBox ? transformPdfBox(rawBox, parentMatrix) : null;
    const hit = pageBox ? boxes.some((target) => pdfBoxesIntersect(pageBox, target)) : false;
    out.push({ ownerForm: formObj, child, parentMatrix, localMatrix, pageBox, hit });
  }
  return hasClipOrAlpha;
}

export function collectFormTextLeaves(
  pdfium: PartialRedactPdfiumModule,
  formObj: number,
  boxes: PdfBox[],
  boundsPtr: number,
): Array<{ obj: number; pageBox: PdfBox }> {
  const matrixPtr = checkedMalloc(pdfium, 24, "form preflight matrix");
  try {
    const formMatrix = readObjectMatrix(pdfium, formObj, matrixPtr) ?? IDENTITY_MATRIX;
    const leaves: LeafEntry[] = [];
    collectFormLeaves(pdfium, formObj, formMatrix, boxes, boundsPtr, matrixPtr, leaves, 0);
    return leaves
      .filter((l): l is LeafEntry & { pageBox: PdfBox } =>
        Boolean(l.hit && l.pageBox && pdfium._FPDFPageObj_GetType(l.child) === FPDF_PAGEOBJ_TEXT),
      )
      .map((l) => ({ obj: l.child, pageBox: l.pageBox }));
  } finally {
    pdfium._free(matrixPtr);
  }
}

export interface FormRedactContext {
  docHandle?: number;
  page?: number;
  textCache?: PageTextCache;
  precomputed?: Map<number, PrecomputedTextPlan>;
}

function throwUnsupportedFormPartial(reason?: string): never {
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    reason ??
      "Partial-line redaction inside this Form XObject is not supported; mask the full line instead.",
  );
}

interface LeafActionResult {
  action: "keep" | "partial" | "split-inserted" | "remove";
  insertedCount: number;
}

function redactTextLeafAction(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  entry: LeafEntry,
  pageBox: PdfBox,
  boxes: PdfBox[],
  ctx: FormRedactContext,
  allowHoistSplit: boolean,
  insertIndex?: number,
): LeafActionResult {
  const canSplitHoist = allowHoistSplit && Boolean(ctx.docHandle && ctx.page);
  const res = redactTextObjectPartiallyDetailed(
    pdfium,
    textPage,
    entry.child,
    pageBox,
    boxes,
    canSplitHoist ? ctx.docHandle : 0,
    canSplitHoist ? ctx.page : 0,
    {
      textCache: ctx.textCache,
      parentMatrix: entry.parentMatrix,
      ownerForm: entry.ownerForm,
      insertIndex,
      disallowShiftingFallback: true,
      precomputed: ctx.precomputed?.get(entry.child),
    },
  );
  if (res.outcome === "untouched") return { action: "keep", insertedCount: 0 };
  if (res.outcome === "redacted") {
    return {
      action: res.insertedCount > 0 ? "split-inserted" : "partial",
      insertedCount: res.insertedCount,
    };
  }
  if (res.partialHit) throwUnsupportedFormPartial(res.reason);
  return { action: "remove", insertedCount: 0 };
}

function redactHitLeafAction(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  entry: LeafEntry,
  boxes: PdfBox[],
  ctx: FormRedactContext,
  allowHoistSplit: boolean,
  insertIndex?: number,
): LeafActionResult {
  if (!entry.pageBox) return { action: "remove", insertedCount: 0 };
  const t = pdfium._FPDFPageObj_GetType(entry.child);
  if (
    t === FPDF_PAGEOBJ_PATH &&
    isSimpleStructuralPath(pdfium, entry.child, entry.pageBox, boxes)
  ) {
    return { action: "keep", insertedCount: 0 };
  }
  if (t === FPDF_PAGEOBJ_TEXT) {
    return redactTextLeafAction(
      pdfium,
      textPage,
      entry,
      entry.pageBox,
      boxes,
      ctx,
      allowHoistSplit,
      insertIndex,
    );
  }
  if (t === FPDF_PAGEOBJ_IMAGE) {
    const r = redactImageObjectWithMatrix(pdfium, entry.child, entry.pageBox, boxes, 0, 0);
    return {
      action: r === "untouched" ? "keep" : r === "redacted" ? "partial" : "remove",
      insertedCount: 0,
    };
  }
  return { action: "remove", insertedCount: 0 };
}

function hoistSurvivingLeafAt(
  pdfium: PdfiumModule,
  page: number,
  entry: LeafEntry,
  matrixPtr: number,
  insertIndex: number | undefined,
): boolean {
  if (!pdfium._FPDFFormObj_RemoveObject(entry.ownerForm, entry.child)) return false;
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
  ctx: FormRedactContext,
): { removed: number; anyKept: boolean } {
  let removed = 0;
  let anyKept = false;
  for (const leaf of leaves) {
    if (!leaf.hit) {
      anyKept = true;
      continue;
    }
    const { action } = redactHitLeafAction(pdfium, textPage, leaf, boxes, ctx, false);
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

function processHoistLeaf(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  leaf: LeafEntry,
  boxes: PdfBox[],
  matrixPtr: number,
  textPage: number,
  ctx: FormRedactContext,
  insertIdx: number | undefined,
): { removed: number; nextIdx: number | undefined } {
  let removed = 0;
  if (leaf.hit) {
    const res = redactHitLeafAction(pdfium, textPage, leaf, boxes, ctx, true, insertIdx);
    if (res.action === "remove") return { removed: 1, nextIdx: insertIdx };
    if (res.action === "split-inserted") {
      return {
        removed: 1,
        nextIdx: insertIdx !== undefined ? insertIdx + res.insertedCount : undefined,
      };
    }
    if (res.action === "partial") removed = 1;
  }
  if (!hoistSurvivingLeafAt(pdfium, page, leaf, matrixPtr, insertIdx)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Failed to preserve non-redacted object inside Form XObject.",
    );
  }
  return { removed, nextIdx: insertIdx !== undefined ? insertIdx + 1 : undefined };
}

function hoistFormLeavesAt(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  formObj: number,
  leaves: readonly LeafEntry[],
  boxes: PdfBox[],
  matrixPtr: number,
  textPage: number,
  ctx: FormRedactContext,
  formIndex?: number,
): number {
  let removedCount = 0;
  let insertIdx = formIndex;
  for (const leaf of leaves) {
    const step = processHoistLeaf(pdfium, page, leaf, boxes, matrixPtr, textPage, ctx, insertIdx);
    removedCount += step.removed;
    insertIdx = step.nextIdx;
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
 * backgrounds, and split partial text runs inside the form (#572, #878, #1156).
 */
export function redactFormObject(
  pdfium: PdfiumModule,
  page: number,
  formObj: number,
  boxes: PdfBox[],
  boundsPtr: number,
  formIndex?: number,
  textPage = 0,
  ctx: FormRedactContext = {},
): { handled: boolean; removed: number } {
  const childCount = pdfium._FPDFFormObj_CountObjects(formObj);
  if (childCount <= 0) return { handled: false, removed: 0 };
  const matrixPtr = checkedMalloc(pdfium, 24, "form object matrix");
  try {
    const formMatrix = readObjectMatrix(pdfium, formObj, matrixPtr) ?? IDENTITY_MATRIX;
    const leaves: LeafEntry[] = [];
    const hasClipOrAlpha = collectFormLeaves(
      pdfium,
      formObj,
      formMatrix,
      boxes,
      boundsPtr,
      matrixPtr,
      leaves,
      0,
    );
    if (!leaves.some((leaf) => leaf.hit)) return { handled: true, removed: 0 };
    const pMod = pdfium as PartialRedactPdfiumModule;
    // Keep clipped/transparent forms (outer or nested) in place so clip paths & opacity stay intact (#878).
    if (hasClipOrAlpha) {
      const { removed, anyKept } = redactFormInPlace(pMod, textPage, leaves, boxes, ctx);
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
      { ...ctx, page },
      formIndex,
    );
    return { handled: true, removed: removedCount };
  } finally {
    pdfium._free(matrixPtr);
  }
}
