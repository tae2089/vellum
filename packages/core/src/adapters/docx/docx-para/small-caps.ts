import { graphemes } from "../../../graphemes.js";
import type { DocxRun, DocxRunStyle } from "../docx-types.js";

interface CapitalSpan {
  text: string;
  style: DocxRunStyle;
}

export function smallCapsSpans(text: string, style: DocxRunStyle): CapitalSpan[] {
  if (!style.smallCaps || style.inline || style.eastAsianLayout || style.math)
    return [{ text, style }];
  const spans: CapitalSpan[] = [];
  const normal = { ...style, smallCaps: false };
  for (const unit of graphemes(text)) {
    // Only lowercase graphemes that actually have a capital form should shrink.
    const selected =
      style.caps || !/^\p{Ll}/u.test(unit) || unit === unit.toUpperCase() ? normal : style;
    const last = spans.at(-1);
    if (last?.style === selected) last.text += unit;
    else spans.push({ text: unit, style: selected });
  }
  return spans;
}

export function splitSmallCapsRuns(runs: DocxRun[]): DocxRun[] {
  if (!runs.some(({ style }) => style.smallCaps)) return runs;
  return runs.flatMap((run) =>
    run.style.ruby
      ? [run]
      : smallCapsSpans(run.text, run.style).map((span) => ({ ...run, ...span })),
  );
}
