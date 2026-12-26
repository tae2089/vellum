import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import { createAnnotTextObject, type VisualAnnotPdfiumModule } from "./pdfium-annot-visuals.js";
import { normalizedPointToPdf } from "./pdfium-coords.js";
import { withWasmBuffers } from "./wasm-memory.js";

// At 100% zoom the overlay uses 1 CSS px per PDF point.
const FONT_SIZE = 13;
const TRACKING = FONT_SIZE * 0.08;
const TILT = (6 * Math.PI) / 180;

function stampError() {
  return new VellumError("PAGE_OPERATION_FAILED", "Failed to flatten the PDF stamp.");
}

function stampFrame(
  pdfium: VisualAnnotPdfiumModule,
  page: number,
  pageInfo: PageInfo,
  rect: Annotation["rect"],
) {
  // Preserve the direction of display-right even on a cropped or rotated PDF page.
  const point = (x: number, y: number) => normalizedPointToPdf(pdfium, page, { x, y }, pageInfo);
  const start = point(rect.x, rect.y);
  const end = point(rect.x + rect.width, rect.y);
  const opposite = point(rect.x + rect.width, rect.y + rect.height);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const width = Math.hypot(dx, dy);
  const height = Math.hypot(opposite.x - end.x, opposite.y - end.y);
  if (!(width > 0 && height > 0)) throw stampError();
  // The overlay's -6deg in screen coordinates is +6deg in PDF coordinates.
  const angle = Math.atan2(dy, dx) + TILT;
  return {
    width,
    height,
    cx: (start.x + opposite.x) / 2,
    cy: (start.y + opposite.y) / 2,
    cos: Math.cos(angle),
    sin: Math.sin(angle),
    stroke: Math.min(2.5, width / 6, height / 6),
  };
}

function textBounds(pdfium: VisualAnnotPdfiumModule, text: number) {
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(16, "stamp text bounds");
    if (!pdfium._FPDFPageObj_GetBounds(text, ptr, ptr + 4, ptr + 8, ptr + 12)) throw stampError();
    const offset = ptr >> 2;
    const [left, bottom, right, top] = pdfium.HEAPF32.subarray(offset, offset + 4);
    if (!(right > left && top > bottom)) throw stampError();
    return { left, bottom, right, top };
  });
}

/** Add both objects to the caller's cleanup list before further fallible PDFium calls. */
export function appendFlattenedStamp(
  pdfium: VisualAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  objects: number[],
): void {
  const { kind, color } = annotation;
  if (kind.type !== "stamp" || !pdfium._FPDFPageObj_Transform) throw stampError();
  const { width, height, cx, cy, cos, sin, stroke } = stampFrame(
    pdfium,
    page,
    pageInfo,
    annotation.rect,
  );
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

  const text = createAnnotTextObject(pdfium, docHandle, "Helvetica-Bold", FONT_SIZE, kind.label);
  if (!text) throw stampError();
  objects.push(text);
  if (!pdfium._FPDFPageObj_SetFillColor(text, color.r, color.g, color.b, color.a))
    throw stampError();
  const { left, bottom, right, top } = textBounds(pdfium, text);
  // Match the tracked label's width while keeping one searchable PDF text run.
  const labelWidth = right - left;
  const tracked = labelWidth + TRACKING * (kind.label.length - 1);
  const scale = Math.min(1, (width - 4 * stroke) / tracked, (height - 4 * stroke) / (top - bottom));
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
