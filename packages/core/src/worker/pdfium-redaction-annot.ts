import { VellumError } from "../errors.js";
import type { PdfBox } from "./pdfium-redaction.js";
import { pdfBoxesIntersect } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FPDF_ANNOT_WIDGET = 20;
const FORM_INFO_BYTES = 160;

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface AnnotRedactPdfiumModule extends PdfiumModule {
  _FPDFPage_RemoveAnnot?: (page: number, index: number) => number;
  _FORM_SetFocusedAnnot?: (formHandle: number, annot: number) => number;
  _FORM_SelectAllText?: (formHandle: number, page: number) => number;
  _FORM_ReplaceSelection?: (formHandle: number, page: number, wsTextPtr: number) => void;
  _FORM_ForceToKillFocus?: (formHandle: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

function readAnnotBox(pdfium: PdfiumModule, annot: number, rectPtr: number): PdfBox | null {
  if (!pdfium._FPDFAnnot_GetRect(annot, rectPtr)) return null;
  const base = rectPtr >> 2;
  const x1 = pdfium.HEAPF32[base];
  const y1 = pdfium.HEAPF32[base + 1];
  const x2 = pdfium.HEAPF32[base + 2];
  const y2 = pdfium.HEAPF32[base + 3];
  return {
    left: Math.min(x1, x2),
    bottom: Math.min(y1, y2),
    right: Math.max(x1, x2),
    top: Math.max(y1, y2),
  };
}

function clearAnnotTextFields(pdfium: PdfiumModule, annot: number): void {
  if (typeof pdfium._FPDFAnnot_SetStringValue !== "function") return;
  const emptyPtr = checkedMalloc(pdfium, 2, "empty utf16 string");
  pdfium.HEAPU8[emptyPtr] = 0;
  pdfium.HEAPU8[emptyPtr + 1] = 0;
  try {
    for (const key of ["Contents", "T", "V", "DV", "AS", "TU", "RV"]) {
      const keyPtr = allocUtf8Checked(pdfium, key, "annot field key");
      try {
        pdfium._FPDFAnnot_SetStringValue(annot, keyPtr, emptyPtr);
      } finally {
        pdfium._free(keyPtr);
      }
    }
  } finally {
    pdfium._free(emptyPtr);
  }
}

function clearWidgetValueViaFormEnv(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  annot: number,
): void {
  if (
    !docHandle ||
    typeof pdfium._FPDFAnnot_GetSubtype !== "function" ||
    pdfium._FPDFAnnot_GetSubtype(annot) !== FPDF_ANNOT_WIDGET ||
    typeof pdfium._FORM_SetFocusedAnnot !== "function" ||
    typeof pdfium._FORM_SelectAllText !== "function" ||
    typeof pdfium._FORM_ReplaceSelection !== "function" ||
    typeof pdfium._FORM_ForceToKillFocus !== "function"
  ) {
    return;
  }
  const infoPtr = checkedMalloc(pdfium, FORM_INFO_BYTES, "redact form info");
  pdfium.HEAPU8.fill(0, infoPtr, infoPtr + FORM_INFO_BYTES);
  pdfium.HEAP32[infoPtr >> 2] = 1;
  const emptyPtr = checkedMalloc(pdfium, 2, "redact empty utf16");
  pdfium.HEAPU8[emptyPtr] = 0;
  pdfium.HEAPU8[emptyPtr + 1] = 0;
  const formHandle = pdfium._FPDFDOC_InitFormFillEnvironment(docHandle, infoPtr);
  try {
    if (!formHandle) return;
    pdfium._FORM_OnAfterLoadPage(page, formHandle);
    try {
      pdfium._FORM_SetFocusedAnnot(formHandle, annot);
      pdfium._FORM_SelectAllText(formHandle, page);
      pdfium._FORM_ReplaceSelection(formHandle, page, emptyPtr);
      pdfium._FORM_ForceToKillFocus(formHandle);
    } finally {
      pdfium._FORM_OnBeforeClosePage(page, formHandle);
    }
  } finally {
    if (formHandle) pdfium._FPDFDOC_ExitFormFillEnvironment(formHandle);
    pdfium._free(emptyPtr);
    pdfium._free(infoPtr);
  }
}

function readAnnotFieldName(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  annot: number,
): string | null {
  if (
    !docHandle ||
    typeof pdfium._FPDFAnnot_GetSubtype !== "function" ||
    pdfium._FPDFAnnot_GetSubtype(annot) !== FPDF_ANNOT_WIDGET ||
    typeof pdfium._FPDFAnnot_GetFormFieldName !== "function"
  ) {
    return null;
  }
  const infoPtr = checkedMalloc(pdfium, FORM_INFO_BYTES, "redact name info");
  pdfium.HEAPU8.fill(0, infoPtr, infoPtr + FORM_INFO_BYTES);
  pdfium.HEAP32[infoPtr >> 2] = 1;
  const formHandle = pdfium._FPDFDOC_InitFormFillEnvironment(docHandle, infoPtr);
  try {
    if (!formHandle) return null;
    pdfium._FORM_OnAfterLoadPage(page, formHandle);
    try {
      const len = pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, 0, 0);
      if (len <= 2) return null;
      const bufPtr = checkedMalloc(pdfium, len, "redact field name");
      try {
        pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, bufPtr, len);
        return new TextDecoder("utf-16le").decode(pdfium.HEAPU8.subarray(bufPtr, bufPtr + len - 2));
      } finally {
        pdfium._free(bufPtr);
      }
    } finally {
      pdfium._FORM_OnBeforeClosePage(page, formHandle);
    }
  } finally {
    if (formHandle) pdfium._FPDFDOC_ExitFormFillEnvironment(formHandle);
    pdfium._free(infoPtr);
  }
}

function redactSingleAnnot(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  index: number,
  boxes: PdfBox[],
  boundsPtr: number,
  redactedFieldNames?: Set<string>,
): boolean {
  const annot = pdfium._FPDFPage_GetAnnot(page, index);
  if (!annot) return false;
  let closed = false;
  try {
    const annotBox = readAnnotBox(pdfium, annot, boundsPtr);
    if (!annotBox || !boxes.some((target) => pdfBoxesIntersect(annotBox, target))) {
      return false;
    }
    const fieldName = redactedFieldNames
      ? readAnnotFieldName(pdfium, docHandle, page, annot)
      : null;
    if (fieldName && redactedFieldNames) redactedFieldNames.add(fieldName);
    clearWidgetValueViaFormEnv(pdfium, docHandle, page, annot);
    clearAnnotTextFields(pdfium, annot);
    pdfium._FPDFPage_CloseAnnot(annot);
    closed = true;
    if (
      typeof pdfium._FPDFPage_RemoveAnnot !== "function" ||
      !pdfium._FPDFPage_RemoveAnnot(page, index)
    ) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to remove redacted annotation from page.",
      );
    }
    return true;
  } finally {
    if (!closed) {
      pdfium._FPDFPage_CloseAnnot(annot);
    }
  }
}

export function redactPageAnnotations(
  pdfium: AnnotRedactPdfiumModule,
  docHandle: number,
  page: number,
  boxes: PdfBox[],
  boundsPtr: number,
  redactedFieldNames?: Set<string>,
): number {
  if (
    typeof pdfium._FPDFPage_GetAnnotCount !== "function" ||
    typeof pdfium._FPDFPage_GetAnnot !== "function" ||
    typeof pdfium._FPDFAnnot_GetRect !== "function"
  ) {
    return 0;
  }
  const annotCount = pdfium._FPDFPage_GetAnnotCount(page);
  let removed = 0;
  for (let i = annotCount - 1; i >= 0; i--) {
    if (redactSingleAnnot(pdfium, docHandle, page, i, boxes, boundsPtr, redactedFieldNames)) {
      removed++;
    }
  }
  return removed;
}
