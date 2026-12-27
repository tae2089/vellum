import type { PdfBox } from "./pdfium-redaction.js";
import {
  type PartialRedactionOutcome,
  redactImageObjectWithMatrix,
} from "./pdfium-redaction-image.js";
import {
  collectSurvivingRuns,
  emitSplitTextObjects,
  type SurvivingTextRun,
  type TextMatrix6,
} from "./pdfium-redaction-text.js";
import {
  chargeWork,
  createPageTextCache,
  createWorkBudget,
  DEFAULT_MAX_PARTIAL_REDACT_WORK,
  type PageTextCache,
  type PageTextWorkBudget,
} from "./pdfium-redaction-text-cache.js";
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
  createPageTextCache,
  createWorkBudget,
  DEFAULT_MAX_PARTIAL_REDACT_WORK,
  getType3PlacementMatrix,
  hasType3FontInPdf,
  type PageTextCache,
  type PageTextWorkBudget,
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

export interface PrecomputedTextPlan {
  status: "untouched" | "full-remove" | "unmappable" | "split";
  objText: string;
  runs: SurvivingTextRun[];
  maskedAll: string | null;
  reason?: string;
}

export interface PartialTextRedactOptions {
  textCache?: PageTextCache;
  parentMatrix?: TextMatrix6;
  ownerForm?: number;
  insertIndex?: number;
  disallowShiftingFallback?: boolean;
  precomputed?: PrecomputedTextPlan;
}

export interface DetailedPartialTextOutcome {
  outcome: PartialRedactionOutcome;
  insertedCount: number;
  partialHit: boolean;
  reason?: string;
}

function hasSurvivingCharAfterMask(original: string, masked: string): boolean {
  let sawMasked = false;
  for (let i = 0; i < original.length; i++) {
    const origCh = original[i] ?? " ";
    const maskCh = masked[i] ?? " ";
    if (!/\s/.test(origCh) && /\s/.test(maskCh)) {
      sawMasked = true;
      continue;
    }
    if (sawMasked && !/\s/.test(maskCh)) return true;
  }
  return false;
}

function readTextObjectString(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  obj: number,
): string | null {
  if (typeof pdfium._FPDFTextObj_GetText !== "function") return null;
  const byteLen = pdfium._FPDFTextObj_GetText(obj, textPage, 0, 0);
  if (byteLen <= 2) return "";
  const txtBuf = checkedMalloc(pdfium, byteLen, "partial redact obj text");
  try {
    pdfium._FPDFTextObj_GetText(obj, textPage, txtBuf, byteLen);
    const units: number[] = [];
    for (let i = 0; i + 1 < byteLen; i += 2) {
      const code = (pdfium.HEAPU8[txtBuf + i] ?? 0) | ((pdfium.HEAPU8[txtBuf + i + 1] ?? 0) << 8);
      if (code === 0) break;
      units.push(code);
    }
    return String.fromCharCode(...units);
  } finally {
    pdfium._free(txtBuf);
  }
}

/**
 * Read-only analysis pass for a single text object using a shared `PageTextCache` (#1722).
 * Throws `VellumError` if the work budget is exceeded without mutating any document object.
 */
export function analyzeTextObjectPartially(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  textCache?: PageTextCache,
): PrecomputedTextPlan {
  if (
    !textPage ||
    typeof pdfium._FPDFTextObj_GetText !== "function" ||
    typeof pdfium._FPDFText_SetText !== "function" ||
    boxes.some((b) => boxContains(b, objBox))
  ) {
    return { status: "full-remove", objText: "", runs: [], maskedAll: null };
  }
  const objText = readTextObjectString(pdfium, textPage, obj);
  if (!objText?.trim()) {
    return { status: "untouched", objText: "", runs: [], maskedAll: null };
  }
  const charBoxPtr = checkedMalloc(pdfium, 48, "partial redact char box");
  try {
    const cache = textCache ?? createPageTextCache(pdfium, textPage, charBoxPtr);
    chargeWork(cache.budget, objText.length);
    const startIdx = cache.findObjTextStart(objText, objBox);
    if (startIdx < 0) {
      return {
        status: "unmappable",
        objText,
        runs: [],
        maskedAll: null,
        reason:
          "Partial-line redaction could not map text positions inside this object; mask the full line instead.",
      };
    }
    const { runs, maskedCount, maskedAll } = collectSurvivingRuns(
      pdfium,
      textPage,
      objText,
      startIdx,
      boxes,
      charBoxPtr,
      cache.budget,
    );
    if (maskedCount === 0) {
      return { status: "untouched", objText, runs, maskedAll: null };
    }
    if (!maskedAll) {
      return { status: "full-remove", objText, runs: [], maskedAll: null };
    }
    return { status: "split", objText, runs, maskedAll };
  } finally {
    pdfium._free(charBoxPtr);
  }
}

/**
 * Masks only the characters inside `boxes` within a single text object so surviving text
 * stays intact at its original coordinates (#574, #643, #644, #652, #1156, #1722).
 */
export function redactTextObjectPartiallyDetailed(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  docHandle = 0,
  page = 0,
  options?: PartialTextRedactOptions,
): DetailedPartialTextOutcome {
  const plan =
    options?.precomputed ??
    analyzeTextObjectPartially(pdfium, textPage, obj, objBox, boxes, options?.textCache);
  if (plan.status === "untouched") {
    return { outcome: "untouched", insertedCount: 0, partialHit: false };
  }
  if (plan.status === "full-remove") {
    return { outcome: "fallback-remove", insertedCount: 0, partialHit: false };
  }
  if (plan.status === "unmappable" || !plan.maskedAll) {
    return {
      outcome: "fallback-remove",
      insertedCount: 0,
      partialHit: true,
      reason: plan.reason,
    };
  }
  if (page && docHandle) {
    const split = emitSplitTextObjects(pdfium, docHandle, page, obj, plan.runs, {
      parentMatrix: options?.parentMatrix,
      ownerForm: options?.ownerForm,
      insertIndex: options?.insertIndex,
    });
    if (split.ok) {
      return { outcome: "redacted", insertedCount: split.insertedCount, partialHit: true };
    }
  }
  if (
    options?.disallowShiftingFallback &&
    hasSurvivingCharAfterMask(plan.objText, plan.maskedAll)
  ) {
    return {
      outcome: "fallback-remove",
      insertedCount: 0,
      partialHit: true,
      reason:
        "Partial-line redaction inside a clipped or transparent Form XObject cannot preserve remaining text position; mask the full line instead.",
    };
  }
  const maskedPtr = allocUtf16Le(pdfium, plan.maskedAll);
  try {
    const ok = pdfium._FPDFText_SetText?.(obj, maskedPtr) === 1;
    if (ok) {
      return { outcome: "redacted", insertedCount: 0, partialHit: true };
    }
    return {
      outcome: "fallback-remove",
      insertedCount: 0,
      partialHit: true,
      reason:
        "Partial-line redaction failed to split or rewrite this text object; mask the full line instead.",
    };
  } finally {
    pdfium._free(maskedPtr);
  }
}

export function redactTextObjectPartially(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  obj: number,
  objBox: PdfBox,
  boxes: PdfBox[],
  docHandle = 0,
  page = 0,
  options?: PartialTextRedactOptions,
): PartialRedactionOutcome {
  return redactTextObjectPartiallyDetailed(
    pdfium,
    textPage,
    obj,
    objBox,
    boxes,
    docHandle,
    page,
    options,
  ).outcome;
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
