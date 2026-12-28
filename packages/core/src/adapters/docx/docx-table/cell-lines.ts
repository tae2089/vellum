import { lineTextOffset } from "../docx-inline.js";
import type { LayoutLine } from "../docx-layout-types.js";

/** Leading a single-spaced line has beyond its font size (`computeDocxLineHeight`). */
const LINE_LEADING = 0.45;

/**
 * Splits a cell line's leading above and below the text (#2848). The baseline sits
 * 0.85em under the line top, so without this all the spare room ends up below.
 * The line box shrinks by what it moves down, so highlights stay inside its slot.
 */
function centerCellLine(line: LayoutLine): LayoutLine {
  // Inline objects hang from the bottom of the line and already fill it.
  if (line.runs.length === 0 || line.runs.some((run) => run.style.inline)) return line;
  const font = Math.max(1, ...line.runs.map((run) => run.style.fontSize));
  const spare = line.height - lineTextOffset(line) - font;
  const shift = Math.max(0, Math.min(spare, font * LINE_LEADING)) / 2;
  return { ...line, y: line.y + shift, height: line.height - shift };
}

/** Vertical-text cells rotate their lines, so only horizontal ones are moved. */
export function centerCellLines(lines: LayoutLine[], vertical: boolean): LayoutLine[] {
  return vertical ? lines : lines.map(centerCellLine);
}
