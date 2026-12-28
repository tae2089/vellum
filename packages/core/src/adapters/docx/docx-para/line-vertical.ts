import { lineTextOffset } from "../docx-inline.js";
import type { LayoutLine } from "../docx-layout-types.js";
import type { DocxRunStyle } from "../docx-types.js";

export function largestLineFont(line: LayoutLine): number {
  return line.runs.reduce(
    (size, run) => Math.max(size, run.style.fontSize),
    Math.max(1, line.listMarkerStyle?.fontSize ?? 0),
  );
}

export function runBaselineShift(style: DocxRunStyle): number {
  // Keep the text/selection metrics in sync with Canvas superscript and subscript.
  const vert =
    style.vertAlign === "superscript"
      ? -style.fontSize * 0.35
      : style.vertAlign === "subscript"
        ? style.fontSize * 0.2
        : 0;
  return vert - (style.positionPt ?? 0);
}

/** Exact lines keep their declared height. Flowing rows reserve room for the positioned ink. */
export function applyLineBaseline(line: LayoutLine, exact: boolean): void {
  let above = 0;
  let below = 0;
  for (const { style } of line.runs) {
    if (style.inline || !style.positionPt) continue;
    above = Math.max(above, style.positionPt);
    below = Math.max(below, -style.positionPt);
  }
  if (!exact && !above && !below) return;
  const font = largestLineFont(line);
  const natural = lineTextOffset(line) + font * 0.85;
  if (exact) line.baseline = Math.min(natural, line.height - font * 0.2 - below);
  else {
    line.baseline = natural + above;
    line.height += above + below;
  }
}
