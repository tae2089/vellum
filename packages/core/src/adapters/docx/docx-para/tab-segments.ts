import { estimateTextWidth } from "../docx-metrics.js";
import type { DocxRun, DocxTabStop } from "../docx-types.js";

export interface DocxTabLayoutMetrics {
  scannedChars: number;
  visitedRuns: number;
  tabStopChecks: number;
}

/** Look ahead only within the current tab field and physical line. */
export function measureSegmentForAlign(
  runs: readonly DocxRun[],
  fromIdx: number,
  fromOffset: number,
  align: DocxTabStop["align"],
  metrics?: DocxTabLayoutMetrics,
): number {
  if (align === "left") return 0;
  const stop = align === "decimal" ? /[\t\n.]/g : /[\t\n]/g;
  let width = 0;
  for (let i = fromIdx; i < runs.length; i++) {
    const run = runs[i];
    if (!run) continue;
    if (metrics) metrics.visitedRuns += 1;
    const offset = i === fromIdx ? fromOffset : 0;
    if (run.style.inline) {
      width += run.style.inline.widthPt;
      continue;
    }
    stop.lastIndex = offset;
    const delimiter = stop.exec(run.text);
    const end = delimiter?.index ?? run.text.length;
    if (metrics) metrics.scannedChars += end - offset;
    width += estimateTextWidth(run.text.slice(offset, end), run.style);
    if (delimiter) break;
  }
  return align === "center" ? width / 2 : width;
}
