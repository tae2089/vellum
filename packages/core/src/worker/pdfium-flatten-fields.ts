import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import {
  createStrokedPathObj,
  type ExtendedAnnotPdfiumModule,
  toPdfPoint,
} from "./pdfium-annot-objects.js";
import { extractPageFormFields } from "./pdfium-forms.js";

export function readFlattenFields(pdfium: ExtendedAnnotPdfiumModule, doc: number, info: PageInfo) {
  if (!pdfium._FPDFDOC_InitFormFillEnvironment || !pdfium._FPDFAnnot_GetFormFieldType) return [];
  return extractPageFormFields(pdfium, doc, info.pageIndex, info.width, info.height).filter(
    (field) => field.type === "checkbox" && field.checked,
  );
}

// PDFium can flatten the widget background without drawing its checked appearance.
export function drawFlattenFields(
  pdfium: ExtendedAnnotPdfiumModule,
  page: number,
  info: PageInfo,
  fields: ReturnType<typeof readFlattenFields>,
) {
  for (const field of fields) {
    const { left: x, top: y, width, height } = field.rect;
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
