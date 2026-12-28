import type { NormalizedRect } from "../../../types.js";
import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { isSafeExternalUrl } from "../docx-link-target.js";
import { getEffectiveFontSize } from "../docx-metrics.js";
import type { ParagraphSegment } from "../docx-run-parser.js";
import type { PositionedRun } from "../docx-wrap.js";
import { isEastAsianBox } from "./east-asian-layout.js";
import { eastAsianRunRect } from "./east-asian-search.js";
import { runBaselineShift } from "./line-vertical.js";

/** Marks only the new runs created by this hyperlink slice, including page-split text. */
export function parseWithLinkTooltip(
  segments: ParagraphSegment[],
  href: string | undefined,
  tooltip: string | undefined,
  parse: () => void,
): void {
  if (!href || !tooltip) {
    parse();
    return;
  }
  const from = Math.max(0, segments.length - 1);
  const previous = segments[from];
  const existingRuns = previous?.kind === "runs" ? previous.runs.length : 0;
  parse();
  for (let i = from; i < segments.length; i++) {
    const segment = segments[i];
    if (segment?.kind !== "runs") continue;
    for (let j = i === from ? existingRuns : 0; j < segment.runs.length; j++) {
      const run = segment.runs[j];
      if (run?.hyperlink === href) run.tooltip = tooltip;
    }
  }
}

export function positionedRunRect(
  page: DocxLayoutPage,
  line: LayoutLine,
  run: PositionedRun,
  textOffset: number,
): NormalizedRect {
  if (isEastAsianBox(run.style)) return eastAsianRunRect(page, line, run, textOffset);
  const font = getEffectiveFontSize(run.style);
  const top =
    line.baseline === undefined
      ? textOffset
      : line.baseline + runBaselineShift(run.style) + (run.baselineShift ?? 0) - font * 0.85;
  const height = line.baseline === undefined ? line.height - textOffset : font * 1.05;
  return {
    left: (line.x + run.x) / page.width,
    top: (line.y + top) / page.height,
    width: Math.max(0.002, run.width / page.width),
    height: Math.max(1, height) / page.height,
  };
}

export function recordRepeatedHeaderLinks(
  page: DocxLayoutPage,
  line: LayoutLine,
  textOffset: number,
  linkCounter: { value: number },
): void {
  for (const run of line.runs) {
    if (!run.text || !run.hyperlink || run.style.inline) continue;
    addRunLink(page, run, positionedRunRect(page, line, run, textOffset), linkCounter);
  }
}

export function addRunLink(
  page: DocxLayoutPage,
  run: PositionedRun,
  rect: NormalizedRect,
  linkCounter: { value: number },
): void {
  if (!run.hyperlink || !isSafeExternalUrl(run.hyperlink)) return;
  page.links.push({
    id: `docx-link-${page.pageIndex}-${linkCounter.value++}`,
    pageIndex: page.pageIndex,
    rect,
    uri: run.hyperlink,
    ...(run.tooltip ? { tooltip: run.tooltip } : {}),
    destPageIndex: null,
  });
}
