import { lineTextOffset } from "../docx-inline.js";
import type { LayoutLine } from "../docx-layout-types.js";

export function largestLineFont(line: LayoutLine): number {
  return line.runs.reduce(
    (size, run) => Math.max(size, run.style.fontSize),
    Math.max(1, line.listMarkerStyle?.fontSize ?? 0),
  );
}

/** An exact line keeps its declared height and gives any overflow to the ascent. */
export function exactLineBaseline(line: LayoutLine): number {
  const font = largestLineFont(line);
  const natural = lineTextOffset(line) + font * 0.85;
  return Math.min(natural, line.height - font * 0.2);
}
