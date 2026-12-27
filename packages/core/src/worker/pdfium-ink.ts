import { resolveStrokeWidthPt } from "../annotation-stroke.js";
import type { Annotation, AnnotationPoint } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import type { AppearancePdfiumModule } from "./pdfium-annot-appearance.js";
import { normalizedRectToPdfBox } from "./pdfium-coords.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";

export function inkError() {
  return new VellumError("PAGE_OPERATION_FAILED", "Failed to preserve PDF ink strokes.");
}

// Zero-length paths have no visible join. Use the same filled disc in the
// editable appearance and on the flattened page, regardless of line caps.
export function appendInkDot(
  pdfium: AppearancePdfiumModule,
  objects: number[],
  center: AnnotationPoint,
  width: number,
  color: Annotation["color"],
) {
  const { x, y } = center;
  const r = width / 2;
  const k = r * (4 / 3) * Math.tan(Math.PI / 8);
  const path = pdfium._FPDFPageObj_CreateNewPath?.(x + r, y);
  if (!path) throw inkError();
  objects.push(path);
  if (
    !pdfium._FPDFPath_BezierTo?.(path, x + r, y + k, x + k, y + r, x, y + r) ||
    !pdfium._FPDFPath_BezierTo(path, x - k, y + r, x - r, y + k, x - r, y) ||
    !pdfium._FPDFPath_BezierTo(path, x - r, y - k, x - k, y - r, x, y - r) ||
    !pdfium._FPDFPath_BezierTo(path, x + k, y - r, x + r, y - k, x + r, y) ||
    !pdfium._FPDFPath_Close?.(path) ||
    !pdfium._FPDFPageObj_SetFillColor(path, color.r, color.g, color.b, color.a) ||
    !pdfium._FPDFPath_SetDrawMode(path, 2, 0)
  )
    throw inkError();
}

// A miter can extend past the radius allowed by the mixed annotation's /Rect.
// Use round joins and caps like the SVG and print paths (fpdf_edit.h).
export function roundInkPath(pdfium: AppearancePdfiumModule, path: number) {
  if (pdfium._FPDFPageObj_SetLineJoin && !pdfium._FPDFPageObj_SetLineJoin(path, 1))
    throw inkError();
  if (pdfium._FPDFPageObj_SetLineCap && !pdfium._FPDFPageObj_SetLineCap(path, 1)) throw inkError();
}

export function hasInkDot(annotation: Annotation) {
  return (
    annotation.kind.type === "ink" && annotation.kind.strokes.some((stroke) => stroke.length === 1)
  );
}

// An SDK rectangle may be only the bounds of the input centers. In the PDF,
// /Rect clips the appearance, so include the full stroke on each edge.
export function inkBounds(
  pdfium: PdfiumModule,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  box: PdfBox,
): PdfBox {
  const { kind } = annotation;
  if (kind.type !== "ink" || !hasInkDot(annotation)) return box;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const stroke of kind.strokes) {
    for (const point of stroke) {
      x0 = Math.min(x0, point.x);
      x1 = Math.max(x1, point.x);
      y0 = Math.min(y0, point.y);
      y1 = Math.max(y1, point.y);
    }
  }
  const ink = normalizedRectToPdfBox(
    pdfium,
    page,
    { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    pageInfo,
  );
  const radius = resolveStrokeWidthPt(kind.strokeWidth, pageInfo.width) / 2;
  return {
    left: Math.min(box.left, ink.left - radius),
    right: Math.max(box.right, ink.right + radius),
    bottom: Math.min(box.bottom, ink.bottom - radius),
    top: Math.max(box.top, ink.top + radius),
  };
}
