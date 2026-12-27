import { decodePdfDocUtf8 } from "../form-pdf-radio.js";
import { isPdfEncryptedOrUnknown } from "../pdf-object-parser.js";
import type { FormField, FormFieldType } from "../types.js";
import { pdfRectToNormalized } from "./pdfium-coords.js";
import {
  MAX_CHOICE_FIELDS_PER_DOC,
  MAX_CHOICE_OPTIONS_PER_FIELD,
  parseChoiceFieldMeta,
  repairChoiceAppearanceInPdf,
  resetFormDocCache,
} from "./pdfium-form-opt.js";
import {
  buildChoiceRepairTarget,
  notifyFormWarning,
  readUtf16,
  updatePageFormFieldValue,
  withFormEnv,
} from "./pdfium-form-update.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { textLimit } from "./pdfium-widget-limit.js";
import { checkedMalloc } from "./wasm-memory.js";

export { buildChoiceRepairTarget, resetFormDocCache, updatePageFormFieldValue };

const FPDF_ANNOT_WIDGET = 20;
const FPDF_FORMFIELD_SIGNATURE = 7;
const FORM_FLAG_READONLY = 1;
const FORM_FLAG_MULTILINE = 1 << 12;
const FORM_FLAG_PASSWORD = 1 << 13;
const FORM_FLAG_COMBO = 1 << 17;
const FORM_FLAG_EDIT = 1 << 18;
const FORM_FLAG_MULTISELECT = 1 << 21;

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
    case FPDF_FORMFIELD_SIGNATURE:
      return "signature";
    default:
      return "unknown";
  }
}

function readFieldOptions(
  pdfium: PdfiumModule,
  formHandle: number,
  annot: number,
  fieldName: string,
  onWarning?: (msg: string) => void,
): string[] {
  const count = pdfium._FPDFAnnot_GetOptionCount(formHandle, annot);
  if (count <= 0) return [];
  const limit = Math.min(count, MAX_CHOICE_OPTIONS_PER_FIELD);
  if (count > MAX_CHOICE_OPTIONS_PER_FIELD) {
    notifyFormWarning(
      `Choice field "${fieldName}" exceeded the ${MAX_CHOICE_OPTIONS_PER_FIELD}-option limit; remaining options were truncated.`,
      onWarning,
    );
  }
  const options: string[] = [];
  for (let i = 0; i < limit; i++) {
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

function choiceKind(flags: number): FormField["choiceKind"] {
  if (!(flags & FORM_FLAG_COMBO)) return "list";
  return flags & FORM_FLAG_EDIT ? "editableCombo" : "combo";
}

function readChoiceDetails(
  pdfium: PdfiumModule,
  formHandle: number,
  annot: number,
  name: string,
  flags: number,
  rawValue: string,
  pdfBytes?: Uint8Array,
  onWarning?: (msg: string) => void,
) {
  const pdfiumOptions = readFieldOptions(pdfium, formHandle, annot, name, onWarning);
  const meta = pdfBytes ? parseChoiceFieldMeta(pdfBytes, name, onWarning) : null;
  const optionItems = meta?.options ?? [];
  const options = pdfiumOptions.length > 0 ? pdfiumOptions : optionItems.map((item) => item.label);
  const multiSelect = (flags & FORM_FLAG_MULTISELECT) !== 0 || Boolean(meta?.multiSelect);
  const selectedValues = multiSelect
    ? meta && meta.selectedValues.length > 0
      ? meta.selectedValues
      : rawValue
        ? [rawValue]
        : []
    : undefined;
  return {
    choiceKind: choiceKind(flags),
    options,
    optionItems,
    multiSelect,
    selectedValues,
    value: selectedValues && selectedValues.length > 0 ? (selectedValues[0] ?? rawValue) : rawValue,
  };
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
  onWarning?: (msg: string) => void,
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
  const checked =
    (type === "checkbox" || type === "radio") &&
    pdfium._FPDFAnnot_IsChecked(formHandle, annot) !== 0;
  const choice =
    type === "select"
      ? readChoiceDetails(pdfium, formHandle, annot, name, flags, rawValue, pdfBytes, onWarning)
      : null;
  const value = choice ? choice.value : type === "radio" ? decodePdfDocUtf8(rawValue) : rawValue;

  return {
    id: `${pageIndex}:${annotIndex}`,
    pageIndex,
    annotIndex,
    name,
    type,
    rect: normalizeAnnotRect(pdfium, page, rectPtr, pageWidth, pageHeight),
    value,
    checked,
    ...(choice
      ? {
          choiceKind: choice.choiceKind,
          options: choice.options,
          ...(choice.optionItems.length > 0 ? { optionItems: choice.optionItems } : {}),
        }
      : { options: [] }),
    readOnly: (flags & FORM_FLAG_READONLY) !== 0,
    ...(type === "text" ? { maxLength: textLimit(pdfium, annot) } : {}),
    ...(type === "text" && (flags & FORM_FLAG_MULTILINE) !== 0 ? { multiline: true } : {}),
    ...(type === "text" && (flags & FORM_FLAG_PASSWORD) !== 0 ? { password: true } : {}),
    ...(choice?.multiSelect ? { multiple: true, selectedValues: choice.selectedValues ?? [] } : {}),
  };
}

/** Updates a form field and, for unencrypted choice fields, repairs `/AP /N` via reload (#1521). */
export function updatePageFormFieldWithRepair(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  annotIndex: number,
  value: string | boolean,
  docBytes: Uint8Array,
  formHandle: number | undefined,
  canRewriteBytes: boolean,
  reloadBytes: (bytes: Uint8Array) => void,
): boolean {
  const choiceTarget =
    typeof value === "string"
      ? buildChoiceRepairTarget(
          pdfium,
          docHandle,
          pageIndex,
          annotIndex,
          value,
          docBytes,
          formHandle,
        )
      : null;
  const updated = updatePageFormFieldValue(
    pdfium,
    docHandle,
    pageIndex,
    annotIndex,
    value,
    docBytes,
    formHandle,
  );
  if (updated && choiceTarget && canRewriteBytes && !isPdfEncryptedOrUnknown(docBytes)) {
    const saved = new Uint8Array(savePdfDocument(pdfium, docHandle));
    const repaired = repairChoiceAppearanceInPdf(saved, choiceTarget);
    if (repaired !== saved) {
      reloadBytes(repaired);
      resetFormDocCache();
    }
  }
  return updated;
}

export function extractPageFormFields(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
  pdfBytes?: Uint8Array,
  existingFormHandle?: number,
  onWarning?: (msg: string) => void,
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
      let choiceCount = 0;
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
            onWarning,
          );
          if (!field) continue;
          if (field.type === "select" && ++choiceCount > MAX_CHOICE_FIELDS_PER_DOC) {
            notifyFormWarning(
              `Page ${pageIndex + 1} exceeded the ${MAX_CHOICE_FIELDS_PER_DOC} choice-field limit; remaining choice fields were skipped.`,
              onWarning,
            );
            break;
          }
          fields.push(field);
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
