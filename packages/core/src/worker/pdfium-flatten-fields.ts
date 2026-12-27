import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import {
  createStrokedPathObj,
  createStrokedRectObj,
  type ExtendedAnnotPdfiumModule,
  toPdfBox,
  toPdfPoint,
} from "./pdfium-annot-objects.js";
import { appendFlattenedText } from "./pdfium-flatten-text.js";
import { extractPageFormFields } from "./pdfium-forms.js";
import { collectPageObjects } from "./pdfium-page-objects.js";

export function readFlattenFields(
  pdfium: ExtendedAnnotPdfiumModule,
  doc: number,
  info: PageInfo,
  bytes?: Uint8Array,
) {
  if (!pdfium._FPDFDOC_InitFormFillEnvironment || !pdfium._FPDFAnnot_GetFormFieldType) return [];
  const fields = extractPageFormFields(pdfium, doc, info.pageIndex, info.width, info.height, bytes);
  const result: typeof fields = [];
  for (const field of fields) {
    if (field.type === "select" && !field.multiple) {
      const option = field.optionItems?.find((item) => item.value === field.value);
      const label = option?.label ?? field.value;
      if (label && (field.choiceKind === "list" || label !== field.value))
        result.push({ ...field, type: "text", value: label });
    } else if (
      field.type === "checkbox" ||
      (field.type === "text" && !field.password && /[\u0080-\uffff]/.test(field.value))
    )
      result.push(field);
  }
  return result;
}

// PDFium can flatten the widget background without drawing its checked appearance.
export function drawFlattenFields(
  pdfium: ExtendedAnnotPdfiumModule,
  doc: number,
  page: number,
  info: PageInfo,
  fields: ReturnType<typeof readFlattenFields>,
) {
  for (const field of fields) {
    const { left: x, top: y, width, height } = field.rect;
    if (field.type === "text") {
      const size = Math.max(6, Math.min(14, (height * info.height - 6) / 1.25));
      const objects = collectPageObjects(pdfium, (objs) =>
        appendFlattenedText(
          pdfium,
          doc,
          page,
          info,
          {
            id: field.id,
            pageIndex: info.pageIndex,
            author: null,
            createdAt: null,
            rect: { x, y, width, height },
            color: { r: 0, g: 0, b: 0, a: 255 },
            kind: { type: "freeText", text: field.value, fontSize: size },
          },
          objs,
        ),
      );
      for (const obj of objects) pdfium._FPDFPage_InsertObject(page, obj);
      continue;
    }
    const border = createStrokedRectObj(
      pdfium,
      toPdfBox(pdfium, page, { x, y, width, height }, info),
      { r: 64, g: 64, b: 64, a: 255 },
      1.75,
    );
    if (border) pdfium._FPDFPage_InsertObject(page, border);
    if (!field.checked) continue;
    const points = [
      [0.18, 0.5],
      [0.42, 0.76],
      [0.84, 0.22],
    ].map(([u, v]) => toPdfPoint(pdfium, page, { x: x + width * u, y: y + height * v }, info));
    const path = createStrokedPathObj(
      pdfium,
      points,
      { r: 0, g: 0, b: 0, a: 255 },
      Math.min(width * info.width, height * info.height) * 0.1,
      false,
    );
    if (!path) throw new VellumError("PAGE_OPERATION_FAILED", "Failed to flatten checkbox.");
    pdfium._FPDFPage_InsertObject(page, path);
  }
}

// Clear only the temporary widget appearance before indices change. Avoid
// drawing an export code or Latin-only copy behind the replacement text.
export function clearRedrawnTextAppearances(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  fields: ReturnType<typeof readFlattenFields>,
) {
  for (const field of fields) {
    if (field.type !== "text") continue;
    const widget = pdfium._FPDFPage_GetAnnot(page, field.annotIndex);
    if (!widget) throw new VellumError("PAGE_OPERATION_FAILED", "Missing field for flattening.");
    try {
      if (!pdfium._FPDFAnnot_SetAP(widget, 0, 0))
        throw new VellumError("PAGE_OPERATION_FAILED", "Cannot reset field appearance.");
    } finally {
      pdfium._FPDFPage_CloseAnnot(widget);
    }
  }
}

// Flatten wraps the original stream in q/Q. Reload before adding page objects
// so GenerateContent uses the new final graphics transform, not its cached inverse.
export function reloadFlattenedPage(
  pdfium: ExtendedAnnotPdfiumModule,
  doc: number,
  page: number,
  index: number,
) {
  pdfium._FPDFPage_Flatten(page, 0);
  pdfium._FPDF_ClosePage(page);
  return pdfium._FPDF_LoadPage(doc, index);
}
