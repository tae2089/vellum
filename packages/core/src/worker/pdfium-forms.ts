import { decodePdfDocUtf8 } from "../form-pdf-radio.js";
import type { FormField, FormFieldType } from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import { applyChoiceFieldUpdate, parseChoiceFieldOptions } from "./pdfium-form-opt.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const FPDF_ANNOT_WIDGET = 20;
const FPDF_FORMFIELD_RADIO = 3;
const FPDF_FORMFIELD_COMBOBOX = 4;
const FPDF_FORMFIELD_LISTBOX = 5;
const FORM_FLAG_READONLY = 1;
const FORM_FLAG_MULTILINE = 1 << 12;
const FORM_FLAG_PASSWORD = 1 << 13;
const FORM_INFO_BYTES = 160;

const utf16Decoder = new TextDecoder("utf-16le");

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
interface ExtendedPdfiumModule extends PdfiumModule {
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

function allocUtf8(pdfium: PdfiumModule, value: string): number {
  return allocUtf8Checked(pdfium, value, "form field utf8");
}

function allocUtf16(pdfium: PdfiumModule, value: string): number {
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

function readUtf16(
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

function mapFieldType(rawType: number): FormFieldType {
  switch (rawType) {
    case 2:
      return "checkbox";
    case 3:
      return "radio";
    case 4:
    case 5:
      return "select";
    case 6:
      return "text";
    default:
      return "unknown";
  }
}

function withFormEnv<T>(pdfium: PdfiumModule, docHandle: number, fn: (formHandle: number) => T): T {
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

function readFieldOptions(pdfium: PdfiumModule, formHandle: number, annot: number): string[] {
  const count = pdfium._FPDFAnnot_GetOptionCount(formHandle, annot);
  if (count <= 0) return [];
  const options: string[] = [];
  for (let i = 0; i < count; i++) {
    options.push(
      readUtf16(pdfium, (ptr, len) =>
        pdfium._FPDFAnnot_GetOptionLabel(formHandle, annot, i, ptr, len),
      ),
    );
  }
  return options;
}

function normalizeAnnotRect(
  pdfium: PdfiumModule,
  page: number,
  rectPtr: number,
  pageWidth: number,
  pageHeight: number,
) {
  const base = rectPtr >> 2;
  const x1 = pdfium.HEAPF32[base];
  const y1 = pdfium.HEAPF32[base + 1];
  const x2 = pdfium.HEAPF32[base + 2];
  const y2 = pdfium.HEAPF32[base + 3];
  return pdfRectToNormalized(
    pdfium,
    page,
    Math.min(x1, x2),
    Math.max(y1, y2),
    Math.max(x1, x2),
    Math.min(y1, y2),
    { width: pageWidth, height: pageHeight },
  );
}

function readWidgetField(
  pdfium: PdfiumModule,
  page: number,
  formHandle: number,
  annot: number,
  rectPtr: number,
  pageIndex: number,
  annotIndex: number,
  pageWidth: number,
  pageHeight: number,
  pdfBytes?: Uint8Array,
): FormField | null {
  if (pdfium._FPDFAnnot_GetSubtype(annot) !== FPDF_ANNOT_WIDGET) return null;
  if (!pdfium._FPDFAnnot_GetRect(annot, rectPtr)) return null;

  const type = mapFieldType(pdfium._FPDFAnnot_GetFormFieldType(formHandle, annot));
  const flags = pdfium._FPDFAnnot_GetFormFieldFlags(formHandle, annot);
  const name = readUtf16(pdfium, (ptr, len) =>
    pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, ptr, len),
  );
  const rawValue = readUtf16(pdfium, (ptr, len) =>
    pdfium._FPDFAnnot_GetFormFieldValue(formHandle, annot, ptr, len),
  );
  const value = type === "radio" ? decodePdfDocUtf8(rawValue) : rawValue;
  const checked =
    (type === "checkbox" || type === "radio") &&
    pdfium._FPDFAnnot_IsChecked(formHandle, annot) !== 0;
  const pdfiumOptions = type === "select" ? readFieldOptions(pdfium, formHandle, annot) : [];
  const optionItems = type === "select" && pdfBytes ? parseChoiceFieldOptions(pdfBytes, name) : [];
  const options = pdfiumOptions.length > 0 ? pdfiumOptions : optionItems.map((item) => item.label);

  return {
    id: `${pageIndex}:${annotIndex}`,
    pageIndex,
    annotIndex,
    name,
    type,
    rect: normalizeAnnotRect(pdfium, page, rectPtr, pageWidth, pageHeight),
    value,
    checked,
    options,
    ...(optionItems.length > 0 ? { optionItems } : {}),
    readOnly: (flags & FORM_FLAG_READONLY) !== 0,
    ...(type === "text" && (flags & FORM_FLAG_MULTILINE) !== 0 ? { multiline: true } : {}),
    ...(type === "text" && (flags & FORM_FLAG_PASSWORD) !== 0 ? { password: true } : {}),
  };
}

export function extractPageFormFields(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
  pdfBytes?: Uint8Array,
  existingFormHandle?: number,
): FormField[] {
  const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
  if (!page) return [];
  const rectPtr = checkedMalloc(pdfium, 16, "form field rect");
  const runWithHandle = (formHandle: number): FormField[] => {
    if (!formHandle) return [];
    pdfium._FORM_OnAfterLoadPage(page, formHandle);
    try {
      const count = pdfium._FPDFPage_GetAnnotCount(page);
      const fields: FormField[] = [];
      for (let i = 0; i < count; i++) {
        const annot = pdfium._FPDFPage_GetAnnot(page, i);
        if (!annot) continue;
        try {
          const field = readWidgetField(
            pdfium,
            page,
            formHandle,
            annot,
            rectPtr,
            pageIndex,
            i,
            pageWidth,
            pageHeight,
            pdfBytes,
          );
          if (field) fields.push(field);
        } finally {
          pdfium._FPDFPage_CloseAnnot(annot);
        }
      }
      return fields;
    } finally {
      pdfium._FORM_OnBeforeClosePage(page, formHandle);
    }
  };
  try {
    return existingFormHandle
      ? runWithHandle(existingFormHandle)
      : withFormEnv(pdfium, docHandle, runWithHandle);
  } finally {
    pdfium._free(rectPtr);
    pdfium._FPDF_ClosePage(page);
  }
}

function updateToggleField(
  pdfium: ExtendedPdfiumModule,
  formHandle: number,
  page: number,
  annot: number,
  fieldType: number,
  value: boolean,
): void {
  if (
    formHandle &&
    typeof pdfium._FORM_OnLButtonDown === "function" &&
    typeof pdfium._FORM_OnLButtonUp === "function"
  ) {
    const isChecked = pdfium._FPDFAnnot_IsChecked(formHandle, annot) !== 0;
    const shouldClick =
      fieldType === FPDF_FORMFIELD_RADIO ? value && !isChecked : isChecked !== value;
    if (!shouldClick) return;

    const rectPtr = checkedMalloc(pdfium, 16, "form field rect");
    try {
      if (pdfium._FPDFAnnot_GetRect(annot, rectPtr)) {
        const base = rectPtr >> 2;
        const cx = (pdfium.HEAPF32[base] + pdfium.HEAPF32[base + 2]) / 2;
        const cy = (pdfium.HEAPF32[base + 1] + pdfium.HEAPF32[base + 3]) / 2;
        pdfium._FORM_OnMouseMove?.(formHandle, page, 0, cx, cy);
        pdfium._FORM_OnLButtonDown(formHandle, page, 0, cx, cy);
        pdfium._FORM_OnLButtonUp(formHandle, page, 0, cx, cy);
        pdfium._FORM_ForceToKillFocus?.(formHandle);
        return;
      }
    } finally {
      pdfium._free(rectPtr);
    }
  }

  const exportVal =
    (formHandle &&
      readUtf16(pdfium, (ptr, len) =>
        pdfium._FPDFAnnot_GetFormFieldExportValue(formHandle, annot, ptr, len),
      )) ||
    "Yes";
  const keyV = allocUtf8(pdfium, "V");
  const keyAs = allocUtf8(pdfium, "AS");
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

function updateStringField(
  pdfium: ExtendedPdfiumModule,
  formHandle: number,
  page: number,
  annot: number,
  fieldType: number,
  value: string,
  pdfBytes?: Uint8Array,
): void {
  const isChoice = fieldType === FPDF_FORMFIELD_COMBOBOX || fieldType === FPDF_FORMFIELD_LISTBOX;
  if (isChoice) {
    const fieldName = formHandle
      ? readUtf16(pdfium, (ptr, len) =>
          pdfium._FPDFAnnot_GetFormFieldName(formHandle, annot, ptr, len),
        )
      : "";
    applyChoiceFieldUpdate(pdfium, formHandle, page, annot, fieldName, value, pdfBytes);
    return;
  }

  const valPtr = allocUtf16(pdfium, value);
  try {
    if (
      formHandle &&
      typeof pdfium._FORM_SetFocusedAnnot === "function" &&
      typeof pdfium._FORM_SelectAllText === "function" &&
      typeof pdfium._FORM_ReplaceSelection === "function" &&
      typeof pdfium._FORM_ForceToKillFocus === "function"
    ) {
      pdfium._FORM_SetFocusedAnnot(formHandle, annot);
      pdfium._FORM_SelectAllText(formHandle, page);
      pdfium._FORM_ReplaceSelection(formHandle, page, valPtr);
      pdfium._FORM_ForceToKillFocus(formHandle);
      return;
    }

    const keyV = allocUtf8(pdfium, "V");
    try {
      pdfium._FPDFAnnot_SetStringValue(annot, keyV, valPtr);
    } finally {
      pdfium._free(keyV);
    }
  } finally {
    pdfium._free(valPtr);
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
        updateToggleField(pdfium, formHandle, page, annot, fieldType, value);
      } else {
        updateStringField(pdfium, formHandle, page, annot, fieldType, value, pdfBytes);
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
