import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";

const SUBTYPE_MAP: Partial<Record<Annotation["kind"]["type"], number>> = {
  note: 1,
  freeText: 3,
  callout: 3,
  rectangle: 5,
  cloud: 5,
  // PDFium cannot create Line, Polygon or PolyLine; see pdfium-annot-shape-save.ts (#4623).
  arrow: 13,
  polygon: 13,
  highlight: 9,
  underline: 10,
  strikeOut: 12,
  stamp: 13,
  watermark: 13,
  signature: 13,
  ink: 15,
};

/** `FPDFANNOT_SUBTYPE_*` that an annotation is created with. */
export function mapSubtype(kindType: Annotation["kind"]["type"]): number {
  const subtype = SUBTYPE_MAP[kindType];
  if (subtype === undefined) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Unsupported annotation type for PDF export: ${kindType}`,
      { details: { kindType } },
    );
  }
  return subtype;
}
