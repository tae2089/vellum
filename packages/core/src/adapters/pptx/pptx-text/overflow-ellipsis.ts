import { graphemes } from "../../../graphemes.js";
import { measurePptxRunText, type PptxTextMeasurer } from "../pptx-text-layout.js";
import type { PptxLaidOutLine } from "../pptx-wrap.js";

/** The last line that fits, painted with "…" in place of what runs past `width`. */
function withEllipsis(line: PptxLaidOutLine, width: number, measure: PptxTextMeasurer) {
  const last = line.runs.at(-1);
  if (!last) return;
  const sizeOf = (text: string) => measurePptxRunText(text, last.fontSize, last, measure);
  const mark = sizeOf("…");
  const before = line.width - last.width;
  const kept = [...graphemes(last.text.trimEnd())];
  while (kept.length > 0 && before + sizeOf(kept.join("")) + mark > width) kept.pop();
  const text = kept.join("").trimEnd();
  const shown = { ...last, text, width: sizeOf(text) };
  const x = (last as { x?: number }).x ?? before;
  line.paintRuns = [
    ...line.runs.slice(0, -1),
    shown,
    { ...last, text: "…", width: mark, x: x + shown.width },
  ];
  delete line.justifyTargetWidth;
}

/**
 * `vertOverflow="ellipsis"` (#3487): lines that do not fit are not painted and the last one that
 * does ends with "…". They keep their text, so search still finds it. Returns the painted height.
 */
export function ellipsizeOverflow(
  lines: PptxLaidOutLine[],
  frame: { startY: number; innerH: number; colW: number; cols: number },
  measure: PptxTextMeasurer,
): number | undefined {
  const bottom = frame.startY + frame.innerH + 0.5;
  const first = lines.findIndex((line, i) => i > 0 && line.y + line.height > bottom);
  if (first < 0) return;
  for (const line of lines.slice(first)) line.hidden = true;
  const last = lines[first - 1];
  if (!last) return;
  withEllipsis(last, frame.colW, measure);
  // In columns only the last one overflows, and the box is anchored by its full height.
  return frame.cols > 1 ? frame.innerH : last.y + last.height - frame.startY;
}
