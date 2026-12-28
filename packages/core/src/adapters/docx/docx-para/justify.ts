import { distributeLine } from "../docx-distribute.js";
import { estimateTextWidth } from "../docx-metrics.js";
import { DEFAULT_RUN_STYLE, type DocxAlign } from "../docx-types.js";
import type { PositionedRun } from "../docx-wrap.js";
import { isAtomicDocxRun } from "./east-asian-layout.js";

function countSpaces(runs: PositionedRun[]): number {
  let count = 0;
  for (const r of runs) {
    if (r.style.inline || isAtomicDocxRun(r.style)) continue;
    for (const ch of r.text) if (ch === " ") count += 1;
  }
  return count;
}

function splitRunForJustify(
  r: PositionedRun,
  stretch: { shift: number; remaining: number },
  perSpace: number,
  out: PositionedRun[],
): void {
  if (r.style.inline || isAtomicDocxRun(r.style) || !r.text.includes(" ")) {
    out.push({ ...r, x: r.x + stretch.shift });
    return;
  }
  const naturalSpace = estimateTextWidth(" ", r.style);
  let localX = r.x + stretch.shift;
  for (const [text] of r.text.matchAll(/ +|[^ ]+/g)) {
    const isSpace = text[0] === " ";
    const stretchedSpaces = isSpace ? Math.min(stretch.remaining, text.length) : 0;
    const extra = stretchedSpaces * perSpace;
    const width = isSpace ? naturalSpace * text.length + extra : estimateTextWidth(text, r.style);
    // Whitespace still contributes characters, paint, and link area after justification.
    out.push({ ...r, text, x: localX, width });
    localX += width;
    stretch.remaining -= stretchedSpaces;
    stretch.shift += extra;
  }
}

/** Distributes remaining width evenly across spaces for justified non-final lines (#673). */
export function justifyPositionedRuns(
  runs: PositionedRun[],
  lineWidth: number,
  availWidth: number,
  align: DocxAlign,
  isLastLine: boolean,
  trailingSpaces = 0,
): PositionedRun[] {
  const extra = availWidth - lineWidth;
  if (align === "distribute" && extra > 0.5) return distributeLine(runs, extra);
  if (align !== "justify" || (extra >= 0 && (isLastLine || extra <= 0.5))) return runs;
  const spaceCount = countSpaces(runs) - trailingSpaces;
  if (spaceCount <= 0) return runs;
  const perSpace = extra / spaceCount;
  // A line may be over because one more word was let in (`fitsByTightening`), not more.
  if (perSpace < 0 && -perSpace * 3.5 > estimateTextWidth(" ", runs[0]?.style ?? DEFAULT_RUN_STYLE))
    return runs;
  const out: PositionedRun[] = [];
  const stretch = { shift: 0, remaining: spaceCount };
  for (const r of runs) splitRunForJustify(r, stretch, perSpace, out);
  return out;
}
