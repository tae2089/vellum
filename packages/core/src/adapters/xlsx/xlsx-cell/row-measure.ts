import type { XlsxTextMeasure } from "../xlsx-text-pieces.js";
import { estimateXlsxCharWidth } from "../xlsx-text-wrap.js";

let context: OffscreenCanvasRenderingContext2D | null | undefined;

/**
 * Measures text for row heights, which are decided before there is a canvas to draw on (#2897).
 * Without any canvas, as in Node, widths are estimated.
 */
export const measureForRows: XlsxTextMeasure = (text, { font, size, bold }) => {
  if (context === undefined)
    context =
      typeof OffscreenCanvas === "function" ? new OffscreenCanvas(1, 1).getContext("2d") : null;
  if (!context) return estimateXlsxCharWidth(text, size, bold);
  context.font = font;
  return context.measureText(text).width;
};
