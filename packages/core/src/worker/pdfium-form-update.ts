import {
  applyChoiceFieldUpdate,
  type ChoiceAppearanceTarget,
  parseChoiceFieldMeta,
  resolveChoiceSelection,
} from "./pdfium-form-opt.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FPDF_ANNOT_WIDGET = 20;
const FPDF_FORMFIELD_RADIO = 3;
const FPDF_FORMFIELD_COMBOBOX = 4;
const FPDF_FORMFIELD_LISTBOX = 5;
const FPDF_FORMFIELD_SIGNATURE = 7;
const FORM_FLAG_MULTISELECT = 1 << 21;
const FORM_INFO_BYTES = 160;
const SURROGATE_PAIR_RE = /[\uD800-\uDBFF][\uDC00-\uDFFF]/;

const utf16Decoder = new TextDecoder("utf-16le");

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
export interface ExtendedFormPdfium extends PdfiumModule {
  _FORM_OnMouseMove?: (
    formHandle: number,
    page: number,
    modifier: number,
    pageX: number,
    pageY: number,
  ) => number;
  _FORM_OnLButtonDown?: (
    formHandle: number,
    page: number,
    modifier: number,
    pageX: number,
    pageY: number,
  ) => number;
  _FORM_OnLButtonUp?: (
    formHandle: number,
    page: number,
    modifier: number,
    pageX: number,
    pageY: number,
  ) => number;
  _FORM_SetFocusedAnnot?: (formHandle: number, annot: number) => number;
  _FORM_SetIndexSelected?: (
    formHandle: number,
    page: number,
    index: number,
    selected: number,
  ) => number;
  _FORM_SelectAllText?: (formHandle: number, page: number) => number;
  _FORM_ReplaceSelection?: (formHandle: number, page: number, wsTextPtr: number) => void;
  _FORM_ForceToKillFocus?: (formHandle: number) => number;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

export function allocUtf16(pdfium: PdfiumModule, value: string): number {
  const byteLen = (value.length + 1) * 2;
  const ptr = checkedMalloc(pdfium, byteLen, "form field utf16");
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    pdfium.HEAPU8[ptr + i * 2] = code & 0xff;
    pdfium.HEAPU8[ptr + i * 2 + 1] = (code >> 8) & 0xff;
  }
  pdfium.HEAPU8[ptr + value.length * 2] = 0;
  pdfium.HEAPU8[ptr + value.length * 2 + 1] = 0;
  return ptr;
}

export function readUtf16(
  pdfium: PdfiumModule,
  reader: (bufPtr: number, bufLen: number) => number,
): string {
  const needed = reader(0, 0);
  if (needed <= 2) return "";
  const ptr = checkedMalloc(pdfium, needed, "form field read utf16");
  try {
    reader(ptr, needed);
    return utf16Decoder.decode(pdfium.HEAPU8.subarray(ptr, ptr + needed - 2));
  } finally {
    pdfium._free(ptr);
  }
}

export function notifyFormWarning(message: string, onWarning?: (msg: string) => void): void {
  if (onWarning) onWarning(message);
  else console.warn(`[vellum] ${message}`);
}

export function withFormEnv<T>(
  pdfium: PdfiumModule,
  docHandle: number,
  fn: (formHandle: number) => T,
): T {
  const infoPtr = checkedMalloc(pdfium, FORM_INFO_BYTES, "form fill info");
  pdfium.HEAPU8.fill(0, infoPtr, infoPtr + FORM_INFO_BYTES);
  pdfium.HEAP32[infoPtr >> 2] = 1;
  const formHandle = pdfium._FPDFDOC_InitFormFillEnvironment(docHandle, infoPtr);
  try {
    return fn(formHandle);
  } finally {
    if (formHandle) pdfium._FPDFDOC_ExitFormFillEnvironment(formHandle);
    pdfium._free(infoPtr);
  }
}

function clickToggleCenter(
  pdfium: ExtendedFormPdfium,
  formHandle: number,
  page: number,
  annot: number,
  fieldType: number,
  value: boolean,
): boolean {
  if (
    !formHandle ||
    typeof pdfium._FORM_OnLButtonDown !== "function" ||
    typeof pdfium._FORM_OnLButtonUp !== "function"
  ) {
    return false;
  }
  const isChecked = pdfium._FPDFAnnot_IsChecked(formHandle, annot) !== 0;
  const shouldClick =
    fieldType === FPDF_FORMFIELD_RADIO ? value && !isChecked : isChecked !== value;
  if (!shouldClick) return true;
  const rectPtr = checkedMalloc(pdfium, 16, "form field rect");
  try {
    if (!pdfium._FPDFAnnot_GetRect(annot, rectPtr)) return false;
    const base = rectPtr >> 2;
    const cx = (pdfium.HEAPF32[base] + pdfium.HEAPF32[base + 2]) / 2;
    const cy = (pdfium.HEAPF32[base + 1] + pdfium.HEAPF32[base + 3]) / 2;
    pdfium._FORM_OnMouseMove?.(formHandle, page, 0, cx, cy);
    pdfium._FORM_OnLButtonDown(formHandle, page, 0, cx, cy);
    pdfium._FORM_OnLButtonUp(formHandle, page, 0, cx, cy);
    pdfium._FORM_ForceToKillFocus?.(formHandle);
    return true;
  } finally {
    pdfium._free(rectPtr);
  }
}

function updateToggleField(
  pdfium: ExtendedFormPdfium,
  formHandle: number,
  page: number,
  annot: number,
  fieldType: number,
  value: boolean,
): void {
  if (clickToggleCenter(pdfium, formHandle, page, annot, fieldType, value)) return;
  const exportVal =
    (formHandle &&
      readUtf16(pdfium, (ptr, len) =>
        pdfium._FPDFAnnot_GetFormFieldExportValue(formHandle, annot, ptr, len),
      )) ||
    "Yes";
  const keyV = allocUtf8Checked(pdfium, "V", "form field key V");
  const keyAs = allocUtf8Checked(pdfium, "AS", "form field key AS");
  const valPtr = allocUtf16(pdfium, value ? exportVal : "Off");
  try {
    pdfium._FPDFAnnot_SetStringValue(annot, keyV, valPtr);
    pdfium._FPDFAnnot_SetStringValue(annot, keyAs, valPtr);
  } finally {
    pdfium._free(keyV);
    pdfium._free(keyAs);
    pdfium._free(valPtr);
  }
}

function writeTextValueDirect(
  pdfium: ExtendedFormPdfium,
  annot: number,
  valPtr: number,
  clearAp: boolean,
): boolean {
  const keyV = allocUtf8Checked(pdfium, "V", "form field key V");
  try {
    const wrote = pdfium._FPDFAnnot_SetStringValue(annot, keyV, valPtr) !== 0;
    if (wrote && clearAp && typeof pdfium._FPDFAnnot_SetAP === "function") {
      pdfium._FPDFAnnot_SetAP(annot, 0, 0);
    }
    return wrote;
  } finally {
    pdfium._free(keyV);
  }
}

function tryFormReplaceText(
  pdfium: ExtendedFormPdfium,
  formHandle: number,
  page: number,
  annot: number,
  valPtr: number,
): boolean {
  if (
    !formHandle ||
    typeof pdfium._FORM_SetFocusedAnnot !== "function" ||
    typeof pdfium._FORM_SelectAllText !== "function" ||
    typeof pdfium._FORM_ReplaceSelection !== "function" ||
    typeof pdfium._FORM_ForceToKillFocus !== "function"
  ) {
    return false;
  }
  pdfium._FORM_SetFocusedAnnot(formHandle, annot);
  pdfium._FORM_SelectAllText(formHandle, page);
  pdfium._FORM_ReplaceSelection(formHandle, page, valPtr);
  pdfium._FORM_ForceToKillFocus(formHandle);
  return true;
}

function readFieldValueText(
  pdfium: ExtendedFormPdfium,
  formHandle: number,
  annot: number,
): string | null {
  return formHandle && typeof pdfium._FPDFAnnot_GetFormFieldValue === "function"
    ? readUtf16(pdfium, (p, l) => pdfium._FPDFAnnot_GetFormFieldValue(formHandle, annot, p, l))
    : null;
}

function updateTextFieldValue(
  pdfium: ExtendedFormPdfium,
  formHandle: number,
  page: number,
  annot: number,
  value: string,
  onWarning?: (msg: string) => void,
): boolean {
  const hasNonBmp = SURROGATE_PAIR_RE.test(value);
  const before = readFieldValueText(pdfium, formHandle, annot);
  const valPtr = allocUtf16(pdfium, value);
  try {
    // PDFium 8230's FORM_ReplaceSelection corrupts UTF-16 surrogate pairs (e.g. 😀 -> \uF600) (#1430).
    if (!hasNonBmp && tryFormReplaceText(pdfium, formHandle, page, annot, valPtr)) {
      const afterEdit = readFieldValueText(pdfium, formHandle, annot);
      if (afterEdit === null || afterEdit === value) return true;
      if (!writeTextValueDirect(pdfium, annot, valPtr, true)) return false;
    } else if (!writeTextValueDirect(pdfium, annot, valPtr, hasNonBmp)) {
      return false;
    }
    const readBack = readFieldValueText(pdfium, formHandle, annot);
    if (readBack === null || readBack === value || (!hasNonBmp && readBack === before)) return true;
    notifyFormWarning(
      `Form field value could not be stored losslessly (expected "${value}", got "${readBack}").`,
      onWarning,
    );
    return false;
  } finally {
    pdfium._free(valPtr);
  }
}

function updateStringField(
  pdfium: ExtendedFormPdfium,
  formHandle: number,
  page: number,
  annot: number,
  fieldType: number,
  value: string,
  pdfBytes?: Uint8Array,
  onWarning?: (msg: string) => void,
): boolean {
  if (fieldType === FPDF_FORMFIELD_SIGNATURE) return false;
  if (fieldType === FPDF_FORMFIELD_COMBOBOX || fieldType === FPDF_FORMFIELD_LISTBOX) {
    const fieldName = formHandle
      ? readUtf16(pdfium, (ptr, len) =>
          pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, ptr, len),
        )
      : "";
    applyChoiceFieldUpdate(pdfium, formHandle, page, annot, fieldName, value, pdfBytes);
    return true;
  }
  return updateTextFieldValue(pdfium, formHandle, page, annot, value, onWarning);
}

/** Returns repair metadata if the given widget is a choice field, or `null` otherwise (#1521). */
export function buildChoiceRepairTarget(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  annotIndex: number,
  value: string,
  pdfBytes?: Uint8Array,
  existingFormHandle?: number,
): ChoiceAppearanceTarget | null {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return null;
  const annot = pdfium._FPDFPage_GetAnnot(page, annotIndex);
  if (!annot) {
    pdfium._FPDF_ClosePage(page);
    return null;
  }
  const inspect = (formHandle: number): ChoiceAppearanceTarget | null => {
    if (!formHandle || pdfium._FPDFAnnot_GetSubtype(annot) !== FPDF_ANNOT_WIDGET) return null;
    pdfium._FORM_OnAfterLoadPage(page, formHandle);
    try {
      const fieldType = pdfium._FPDFAnnot_GetFormFieldType(formHandle, annot);
      if (fieldType !== FPDF_FORMFIELD_COMBOBOX && fieldType !== FPDF_FORMFIELD_LISTBOX) {
        return null;
      }
      const flags = pdfium._FPDFAnnot_GetFormFieldFlags(formHandle, annot);
      const fieldName = readUtf16(pdfium, (ptr, len) =>
        pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, ptr, len),
      );
      const meta = pdfBytes ? parseChoiceFieldMeta(pdfBytes, fieldName) : null;
      const items = meta?.options ?? [];
      const multiSelect = (flags & FORM_FLAG_MULTISELECT) !== 0 || Boolean(meta?.multiSelect);
      if (multiSelect && value.includes("\n")) {
        const resolved = value
          .split("\n")
          .filter((p) => p.length > 0)
          .map((p) => resolveChoiceSelection(items, p));
        return {
          pageIndex,
          annotIndex,
          fieldName,
          displayLabel: resolved.map((r) => r.displayLabel).join(", "),
          exportValues: resolved.map((r) => r.exportValue),
        };
      }
      const sel = resolveChoiceSelection(items, value);
      return {
        pageIndex,
        annotIndex,
        fieldName,
        displayLabel: sel.displayLabel,
        exportValue: sel.exportValue,
      };
    } finally {
      pdfium._FORM_OnBeforeClosePage(page, formHandle);
    }
  };
  try {
    return existingFormHandle
      ? inspect(existingFormHandle)
      : withFormEnv(pdfium, docHandle, inspect);
  } finally {
    pdfium._FPDFPage_CloseAnnot(annot);
    pdfium._FPDF_ClosePage(page);
  }
}

export function updatePageFormFieldValue(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  annotIndex: number,
  value: string | boolean,
  pdfBytes?: Uint8Array,
  existingFormHandle?: number,
  onWarning?: (msg: string) => void,
): boolean {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return false;
  const annot = pdfium._FPDFPage_GetAnnot(page, annotIndex);
  if (!annot) {
    pdfium._FPDF_ClosePage(page);
    return false;
  }
  const runWithHandle = (formHandle: number): boolean => {
    if (formHandle) pdfium._FORM_OnAfterLoadPage(page, formHandle);
    try {
      if (pdfium._FPDFAnnot_GetSubtype(annot) !== FPDF_ANNOT_WIDGET) return false;
      const fieldType = formHandle ? pdfium._FPDFAnnot_GetFormFieldType(formHandle, annot) : 0;
      if (typeof value === "boolean") {
        if (fieldType === FPDF_FORMFIELD_SIGNATURE) return false;
        updateToggleField(pdfium, formHandle, page, annot, fieldType, value);
      } else if (
        !updateStringField(pdfium, formHandle, page, annot, fieldType, value, pdfBytes, onWarning)
      ) {
        return false;
      }
      pdfium._FPDFPage_GenerateContent(page);
      return true;
    } finally {
      if (formHandle) pdfium._FORM_OnBeforeClosePage(page, formHandle);
    }
  };
  try {
    return existingFormHandle
      ? runWithHandle(existingFormHandle)
      : withFormEnv(pdfium, docHandle, runWithHandle);
  } finally {
    pdfium._FPDFPage_CloseAnnot(annot);
    pdfium._FPDF_ClosePage(page);
  }
}
