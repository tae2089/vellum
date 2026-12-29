import { mathBox } from "../../office-math/box.js";
import { lineTextOffset } from "../docx-inline.js";
import type { LayoutLine } from "../docx-layout-types.js";
import { getEffectiveFontSize } from "../docx-metrics.js";
import type { DocxParagraph, DocxRunStyle } from "../docx-types.js";
import { fontLineRatio } from "./font-line-height.js";

/** Above this line height per font size, `lineTextAscent` lowers the baseline (#3903). */
export const TALL_LINE_RATIO = 1.15;

/** Baseline distance below line text top, honoring tall-metric fonts like Malgun Gothic (#3903). */
export function lineTextAscent(line: LayoutLine): number {
  let ascent = Math.max(1, line.listMarkerStyle?.fontSize ?? 0) * 0.85;
  for (const run of line.runs) {
    if (run.style.inline) continue;
    const ratio = fontLineRatio(run.style.fontFamily, run.text);
    const ascentRatio = ratio > TALL_LINE_RATIO ? Math.max(0.85, ratio - 0.29) : 0.85;
    ascent = Math.max(ascent, run.style.fontSize * ascentRatio);
  }
  return ascent;
}

/** PDF export baseline distance below `line.y` (keeps default Latin at 1.0em, lifts tall fonts, #3903). */
export function pdfLineBaseline(line: LayoutLine, fontSize: number): number {
  return line.baseline ?? lineTextOffset(line) + Math.max(fontSize, lineTextAscent(line));
}

export function applyMathLineBounds(line: LayoutLine, exact: boolean): void {
  if (exact || !line.runs.some(({ style }) => style.math)) return;
  const natural = line.baseline ?? lineTextOffset(line) + lineTextAscent(line);
  let ascent = natural;
  let descent = 0;
  for (const { style, baselineShift } of line.runs) {
    if (!style.math) continue;
    const box = mathBox(style.math, style.fontSize, () => 0);
    const shift = runBaselineShift(style) + (baselineShift ?? 0);
    ascent = Math.max(ascent, box.ascent - shift);
    descent = Math.max(descent, box.descent + shift);
  }
  line.baseline = ascent;
  line.height = Math.max(line.height + ascent - natural, ascent + descent);
}

export function largestLineFont(line: LayoutLine): number {
  return line.runs.reduce(
    (size, run) => Math.max(size, run.style.fontSize),
    Math.max(1, line.listMarkerStyle?.fontSize ?? 0),
  );
}

const TEXT_ALIGNMENT_FACTOR = { top: -0.85, center: -0.325, bottom: 0.2 };

export function alignLineText(line: LayoutLine, align: DocxParagraph["textAlignment"]): void {
  if (align !== "top" && align !== "center" && align !== "bottom") return;
  const font = largestLineFont(line);
  line.baseline ??= lineTextOffset(line) + lineTextAscent(line);
  line.runs = line.runs.map((run) =>
    run.style.inline
      ? run
      : {
          ...run,
          baselineShift: (font - getEffectiveFontSize(run.style)) * TEXT_ALIGNMENT_FACTOR[align],
        },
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
  const natural = lineTextOffset(line) + lineTextAscent(line);
  if (exact) line.baseline = Math.min(natural, line.height - font * 0.2 - below);
  else {
    line.baseline = natural + above;
    line.height += above + below;
  }
}
