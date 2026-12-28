import type { AnnotationRect } from "../annotation-types.js";
import type { PageInfo } from "../types.js";
import { displayFrame } from "./pdfium-display-frame.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule } from "./pdfium-types.js";

// biome-ignore-start lint/style/useNamingConvention: External PDFium C ABI symbols
type TransformModule = PdfiumModule & {
  _FPDFPageObj_Transform?: (
    obj: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) => void;
};
// biome-ignore-end lint/style/useNamingConvention: External PDFium C ABI symbols

/**
 * Builds objects the way the reader sees them: on a turned page they are laid out in a box of
 * the display size around the origin, then turned and moved into place (#3473).
 */
export function buildUpright(
  pdfium: TransformModule,
  page: number,
  pageInfo: PageInfo,
  rect: AnnotationRect,
  box: PdfBox,
  build: (box: PdfBox) => number[],
): number[] {
  const { width, height, cx, cy, cos, sin } = displayFrame(pdfium, page, pageInfo, rect);
  const upright = cos > 0 && Math.abs(sin) < 1e-6;
  if (upright || !pdfium._FPDFPageObj_Transform) return build(box);
  const objects = build({
    left: -width / 2,
    bottom: -height / 2,
    right: width / 2,
    top: height / 2,
  });
  for (const obj of objects) pdfium._FPDFPageObj_Transform(obj, cos, sin, -sin, cos, cx, cy);
  return objects;
}
