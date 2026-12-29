import { lineTextOffset } from "../docx-inline.js";
import type { LayoutLine } from "../docx-layout-types.js";
import { fontLineRatio } from "../docx-para/font-line-height.js";
import { lineTextAscent } from "../docx-para/line-vertical.js";

/** Leading a single-spaced line has beyond its font size (`computeDocxLineHeight`). */
const LINE_LEADING = 0.45;

/** Fonts above this line height, such as Malgun Gothic, keep the baseline Word gives them (#3903). */
const TALL_FONT_RATIO = 1.5;

/**
 * Splits a cell line's leading above and below the text (#2848).
 * Tall fonts already have their spare room above the
 * letters. Other text is centered from the plain baseline, so it does not move down twice.
 */
function centerCellLine(line: LayoutLine): LayoutLine {
  // Inline objects hang from the bottom of the line and already fill it.
  if (line.runs.length === 0 || line.runs.some((run) => run.style.inline)) return line;
  const isTall = line.runs.some(
    (run) => !run.style.inline && fontLineRatio(run.style.fontFamily, run.text) > TALL_FONT_RATIO,
  );
  if (isTall) return line;
  const font = Math.max(1, ...line.runs.map((run) => run.style.fontSize));
  const spare = line.height - lineTextOffset(line) - font;
  const shift = Math.max(0, Math.min(spare, font * LINE_LEADING)) / 2;
  const plain = lineTextOffset(line) + font * 0.85;
  const lowered = line.baseline === undefined && lineTextAscent(line) > font * 0.85;
  return {
    ...line,
    y: line.y + shift,
    height: line.height - shift,
    ...(lowered ? { baseline: plain } : {}),
  };
}

/** Vertical-text cells rotate their lines, so only horizontal ones are moved. */
export function centerCellLines(lines: LayoutLine[], vertical: boolean): LayoutLine[] {
  return vertical ? lines : lines.map(centerCellLine);
}
