import type { PdfBox } from "./pdfium-redaction.js";
import { collectFormTextLeaves, redactFormObject } from "./pdfium-redaction-form.js";
import { boxesIntersect, readObjectBoxLocal } from "./pdfium-redaction-geometry.js";
import {
  analyzeTextObjectPartially,
  createPageTextCache,
  type PageTextCache,
  type PageTextWorkBudget,
  type PartialRedactPdfiumModule,
  type PrecomputedTextPlan,
  redactTextObjectPartiallyDetailed,
  tryPartialObjectRedaction,
} from "./pdfium-redaction-partial.js";
import { isSimpleStructuralPath, redactPathObject } from "./pdfium-redaction-path.js";
import { checkedMalloc } from "./wasm-memory.js";

const FPDF_PAGEOBJ_TEXT = 1;
const FPDF_PAGEOBJ_PATH = 2;
const FPDF_PAGEOBJ_FORM = 5;

function redactSingleObject(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  textPage: number,
  textCache: PageTextCache | undefined,
  plans: Map<number, PrecomputedTextPlan>,
  obj: number,
  objIndex: number,
  canInspectType: boolean,
  boxes: PdfBox[],
  boundsPtr: number,
): { removed: number; widened: boolean } {
  const objType = canInspectType ? pdfium._FPDFPageObj_GetType(obj) : 0;
  if (objType === FPDF_PAGEOBJ_FORM) {
    const formRes = redactFormObject(pdfium, page, obj, boxes, boundsPtr, objIndex, textPage, {
      docHandle,
      page,
      textCache,
      precomputed: plans,
    });
    if (formRes.handled) return { removed: formRes.removed, widened: false };
  }
  const objBox = readObjectBoxLocal(pdfium, obj, boundsPtr);
  if (!objBox || !boxes.some((target) => boxesIntersect(objBox, target))) {
    return { removed: 0, widened: false };
  }
  let outcome: "redacted" | "untouched" | "fallback-remove";
  if (objType === FPDF_PAGEOBJ_PATH) {
    outcome = isSimpleStructuralPath(pdfium, obj, objBox, boxes)
      ? "untouched"
      : redactPathObject(pdfium, page, obj, boxes);
  } else if (objType === FPDF_PAGEOBJ_TEXT) {
    outcome = redactTextObjectPartiallyDetailed(
      pdfium,
      textPage,
      obj,
      objBox,
      boxes,
      docHandle,
      page,
      { textCache, precomputed: plans.get(obj) },
    ).outcome;
  } else {
    outcome = tryPartialObjectRedaction(
      pdfium,
      objType,
      textPage,
      obj,
      objBox,
      boxes,
      docHandle,
      page,
    );
  }
  if (outcome === "redacted") return { removed: 1, widened: false };
  if (outcome === "untouched") return { removed: 0, widened: false };
  if (pdfium._FPDFPage_RemoveObject(page, obj)) {
    pdfium._FPDFPageObj_Destroy(obj);
    return { removed: 1, widened: true };
  }
  return { removed: 0, widened: false };
}

function recordFormTextPlans(
  pdfium: PartialRedactPdfiumModule,
  formObj: number,
  boxes: PdfBox[],
  boundsPtr: number,
  textPage: number,
  textCache: PageTextCache,
  plans: Map<number, PrecomputedTextPlan>,
): void {
  if (pdfium._FPDFFormObj_CountObjects(formObj) <= 0) return;
  for (const leaf of collectFormTextLeaves(pdfium, formObj, boxes, boundsPtr)) {
    if (plans.has(leaf.obj)) continue;
    plans.set(
      leaf.obj,
      analyzeTextObjectPartially(pdfium, textPage, leaf.obj, leaf.pageBox, boxes, textCache),
    );
  }
}

function preflightPageTextPlans(
  pdfium: PartialRedactPdfiumModule,
  page: number,
  objCount: number,
  canInspectType: boolean,
  boxes: PdfBox[],
  boundsPtr: number,
  textPage: number,
  textCache: PageTextCache,
): Map<number, PrecomputedTextPlan> {
  const plans = new Map<number, PrecomputedTextPlan>();
  if (!textPage || !canInspectType) return plans;
  for (let i = objCount - 1; i >= 0; i--) {
    const obj = pdfium._FPDFPage_GetObject(page, i);
    if (!obj) continue;
    const objType = pdfium._FPDFPageObj_GetType(obj);
    if (objType === FPDF_PAGEOBJ_FORM) {
      recordFormTextPlans(pdfium, obj, boxes, boundsPtr, textPage, textCache, plans);
      continue;
    }
    if (objType !== FPDF_PAGEOBJ_TEXT) continue;
    const objBox = readObjectBoxLocal(pdfium, obj, boundsPtr);
    if (!objBox || !boxes.some((target) => boxesIntersect(objBox, target))) continue;
    plans.set(obj, analyzeTextObjectPartially(pdfium, textPage, obj, objBox, boxes, textCache));
  }
  return plans;
}

/**
 * Redacts all intersecting objects on `page` using a single-read `PageTextCache` and a
 * read-only preflight that throws `VellumError` before any mutation if `budget` is exceeded (#1722).
 */
export function redactPageObjects(
  pdfium: PartialRedactPdfiumModule,
  docHandle: number,
  page: number,
  boxes: PdfBox[],
  boundsPtr: number,
  budget: PageTextWorkBudget,
): { removed: number; widenedCount: number } {
  const canInspectType = typeof pdfium._FPDFPageObj_GetType === "function";
  const textPage =
    typeof pdfium._FPDFText_LoadPage === "function" ? pdfium._FPDFText_LoadPage(page) : 0;
  const charBoxPtr = textPage ? checkedMalloc(pdfium, 48, "redaction text cache box") : 0;
  const textCache = textPage
    ? createPageTextCache(pdfium, textPage, charBoxPtr, { budget })
    : undefined;
  const objCount = pdfium._FPDFPage_CountObjects(page);
  let removed = 0;
  let widenedCount = 0;
  try {
    const plans = textCache
      ? preflightPageTextPlans(
          pdfium,
          page,
          objCount,
          canInspectType,
          boxes,
          boundsPtr,
          textPage,
          textCache,
        )
      : new Map<number, PrecomputedTextPlan>();
    for (let i = objCount - 1; i >= 0; i--) {
      const obj = pdfium._FPDFPage_GetObject(page, i);
      if (!obj) continue;
      const res = redactSingleObject(
        pdfium,
        docHandle,
        page,
        textPage,
        textCache,
        plans,
        obj,
        i,
        canInspectType,
        boxes,
        boundsPtr,
      );
      removed += res.removed;
      if (res.widened) widenedCount += 1;
    }
  } finally {
    if (charBoxPtr) pdfium._free(charBoxPtr);
    if (textPage) pdfium._FPDFText_ClosePage(textPage);
  }
  return { removed, widenedCount };
}
