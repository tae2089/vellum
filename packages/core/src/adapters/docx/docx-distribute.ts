import { graphemes } from "../../graphemes.js";
import type { PositionedRun } from "./docx-wrap.js";

// Keep each logical run intact so selecting or finding distributed text
// does not introduce artificial spaces between visible characters.
export function distributeLine(runs: PositionedRun[], extra: number) {
  const counts = runs.map((r) => Array.from(graphemes(r.text)).length);
  const total = counts.reduce((a, b) => a + b, 0);
  if (total < 2) return runs.map((run) => ({ ...run, x: run.x + extra / 2 }));
  const gap = extra / (total - 1);
  let offset = 0;
  return runs.map((run, index) => {
    const x = run.x + offset;
    const n = counts[index];
    offset += n * gap;
    return {
      ...run,
      x,
      width: run.width + Math.max(0, n - 1) * gap,
      style: { ...run.style, charSpacingPt: (run.style.charSpacingPt ?? 0) + gap },
    };
  });
}
