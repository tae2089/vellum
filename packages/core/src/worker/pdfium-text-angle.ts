import type { TextSpan } from "../types.js";
import type { PdfiumModule } from "./pdfium-types.js";

/** Which way a span's line runs on the page as shown, clockwise from upright (#2589). */
export type AngledTextSpan = TextSpan & { angle?: 90 | 180 | 270 };

/**
 * The page's `/Rotate` turns the line clockwise, and so does the text's own angle, which PDFium
 * gives in radians clockwise (a line written upwards reads as 270 degrees). Only quarter turns
 * are reported.
 */
export function spanAngle(
  pdfium: PdfiumModule,
  textPage: number,
  charIndex: number,
  pageQuarters: number,
): AngledTextSpan["angle"] {
  const own = pdfium._FPDFText_GetCharAngle?.(textPage, charIndex) ?? 0;
  const degrees = pageQuarters * 90 + (own > 0 ? (own * 180) / Math.PI : 0);
  const turned = ((Math.round(degrees / 90) % 4) + 4) % 4;
  if (Math.abs(degrees / 90 - Math.round(degrees / 90)) > 0.05) return undefined;
  return turned === 1 ? 90 : turned === 2 ? 180 : turned === 3 ? 270 : undefined;
}
