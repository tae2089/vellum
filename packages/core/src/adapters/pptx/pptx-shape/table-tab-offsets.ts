import { runOffsets } from "../../office-search-widths.js";
import { measurePptxRunText, type PptxTextMeasurer } from "../pptx-text-layout.js";
import type { PptxLaidOutLine } from "../pptx-wrap.js";

/** Keep the two edges of a tab separate so a hit after it starts on the painted word. */
export function tableTabSearchOffsets(
  line: PptxLaidOutLine,
  text: string,
  measurer: PptxTextMeasurer,
): number[] {
  if (line.width <= 0) return [];
  const offsets: number[] = [0];
  let index = 0;
  const normalize = (x: number) => Math.max(0, Math.min(1, x / line.width));
  for (const run of line.runs) {
    while (line.text[index] === "\t") offsets[++index] = normalize(run.x);
    if (!line.text.startsWith(run.text, index)) return [];
    const size = run.baseline ? run.fontSize * 0.65 : run.fontSize;
    const advances = runOffsets(run.text, (ch) => measurePptxRunText(ch, size, run, measurer));
    for (let i = 1; i <= run.text.length; i++) {
      offsets[index + i] = normalize(run.x + (advances[i] ?? 0) * run.width);
    }
    index += run.text.length;
  }
  const start = line.text.length - line.text.trimStart().length;
  return offsets.slice(start, start + text.length + 1);
}
