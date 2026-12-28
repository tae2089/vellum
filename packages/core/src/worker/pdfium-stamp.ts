import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import { createAnnotTextObject, type VisualAnnotPdfiumModule } from "./pdfium-annot-visuals.js";
import { displayFrame, textBounds } from "./pdfium-display-frame.js";

// At 100% zoom the overlay uses 1 CSS px per PDF point.
const FONT_SIZE = 13;
const TRACKING = FONT_SIZE * 0.08;
const TILT = (6 * Math.PI) / 180;

function stampError() {
  return new VellumError("PAGE_OPERATION_FAILED", "Failed to flatten the PDF stamp.");
}

/** Add both objects to the caller's cleanup list before further fallible PDFium calls. */
export function appendFlattenedStamp(
  pdfium: VisualAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  objects: number[],
  target: "page" | "annotation" = "page",
): void {
  const { kind, color } = annotation;
  if (kind.type !== "stamp" || !pdfium._FPDFPageObj_Transform) throw stampError();
  const frame = displayFrame(pdfium, page, pageInfo, annotation.rect);
  const { width, height, cx, cy } = frame;
  // An annotation's appearance is cut at its rectangle, which the tilted corners would leave.
  const angle = Math.atan2(frame.sin, frame.cos) + (target === "page" ? TILT : 0);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const stroke = Math.min(2.5, width / 6, height / 6);
  const w = width - stroke;
  const h = height - stroke;
  const border = pdfium._FPDFPageObj_CreateNewRect(-w / 2, -h / 2, w, h);
  if (!border) throw stampError();
  objects.push(border);
  if (
    !pdfium._FPDFPageObj_SetStrokeColor?.(border, color.r, color.g, color.b, color.a) ||
    !pdfium._FPDFPageObj_SetStrokeWidth?.(border, stroke) ||
    !pdfium._FPDFPath_SetDrawMode(border, 0, 1)
  )
    throw stampError();
  pdfium._FPDFPageObj_Transform(border, cos, sin, -sin, cos, cx, cy);

  if (!kind.label.trim()) return;
  const text = createAnnotTextObject(pdfium, docHandle, "Helvetica-Bold", FONT_SIZE, kind.label);
  if (!text) throw stampError();
  objects.push(text);
  if (!pdfium._FPDFPageObj_SetFillColor(text, color.r, color.g, color.b, color.a))
    throw stampError();
  const { left, bottom, right, top } = textBounds(pdfium, text, stampError);
  // Match the tracked label's width while keeping one searchable PDF text run.
  const labelWidth = right - left;
  const labelHeight = top - bottom;
  if (
    !Number.isFinite(labelWidth) ||
    labelWidth <= 0 ||
    !Number.isFinite(labelHeight) ||
    labelHeight <= 0
  )
    throw stampError();
  const tracked = labelWidth + TRACKING * (kind.label.length - 1);
  const scale = Math.min(1, (width - 4 * stroke) / tracked, (height - 4 * stroke) / labelHeight);
  const sx = scale * (tracked / labelWidth);
  const x = ((left + right) / 2) * sx;
  const y = ((bottom + top) / 2) * scale;
  pdfium._FPDFPageObj_Transform(
    text,
    cos * sx,
    sin * sx,
    -sin * scale,
    cos * scale,
    cx - cos * x + sin * y,
    cy - sin * x - cos * y,
  );
}
