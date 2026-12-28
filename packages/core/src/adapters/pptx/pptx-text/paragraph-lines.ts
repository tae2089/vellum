import { measurePptxBulletOffset, pickPptxLineBulletFields } from "../pptx-bullet-utils.js";
import {
  applyTabStopsToRuns,
  DEFAULT_PPTX_TAB_INTERVAL_PT,
  type PptxTextMeasurer,
} from "../pptx-text-layout.js";
import { computeAlignedLineX } from "../pptx-text-styles.js";
import type { PptxParagraph, PptxRun, PptxTabStop } from "../pptx-types.js";
import type { PptxLaidOutLine } from "../pptx-wrap.js";
import { mathLineRoom } from "./math-run.js";
import type { PptxFlowParagraph } from "./para-layout.js";
import { wrapPptxRuns } from "./wrap-runs.js";

function computeLineHeight(para: PptxParagraph, baseFont: number): number {
  if (para.lineSpacingPts !== undefined && para.lineSpacingPts > 0) {
    return Math.max(para.lineSpacingPts, baseFont);
  }
  return baseFont * 1.35 * (para.lineSpacingPct ?? 1);
}

function buildWrappedLine(
  para: PptxFlowParagraph,
  entry: ReturnType<typeof wrapPptxRuns>[number],
  prev: ReturnType<typeof wrapPptxRuns>[number] | undefined,
  idx: number,
  isLast: boolean,
  geom: {
    textLeft: number;
    availW: number;
    innerX: number;
    markerGap: number;
    y: number;
    noWrap: boolean;
    measure: PptxTextMeasurer;
  },
): PptxLaidOutLine {
  const size = entry.maxFont || para.fontSize;
  const lineH = Math.max(computeLineHeight(para, size), mathLineRoom(entry.runs, size).height);
  const tabbed = applyTabStopsToRuns(
    entry.runs,
    geom.textLeft - geom.innerX,
    idx === 0 ? firstLineTabStops(para) : para.tabStops,
    para.defTabSz ?? DEFAULT_PPTX_TAB_INTERVAL_PT,
    geom.measure,
  );
  const runs = tabbed ? tabbed.runs : entry.runs;
  // Spaces hanging at a wrap point stay out of the width, with or without tabs.
  const hanging = entry.runs.reduce((sum, r) => sum + r.width, 0) - entry.width;
  const width = tabbed ? tabbed.width - hanging : entry.width;
  const text = tabbed ? tabbed.text : entry.runs.map((r) => r.text).join("");
  const startX = computeAlignedLineX(geom.textLeft, geom.availW, width, para.align, geom.noWrap);
  const markerX = geom.markerGap > 0 ? Math.max(geom.innerX, startX - geom.markerGap) : geom.innerX;
  const prevEndedSpace = /\s$/.test(prev?.runs.at(-1)?.text ?? "");
  const droppedSpaceBefore = Boolean(entry.droppedSpaceBefore || prevEndedSpace);
  const isJustified =
    !tabbed && !geom.noWrap && para.align === "justify" && !isLast && /\s/.test(text.trim());
  return {
    x: startX,
    y: geom.y,
    width,
    height: lineH,
    runs,
    text,
    align: para.align,
    ...(para.marginRight ? { marginRight: para.marginRight } : {}),
    ...(para.fontAlign ? { fontAlign: para.fontAlign } : {}),
    ...(isJustified ? { justifyTargetWidth: geom.availW } : {}),
    ...(idx === 0 ? pickPptxLineBulletFields(para, markerX) : {}),
    ...(entry.softWrap ? { softWrap: true } : {}),
    ...(droppedSpaceBefore ? { droppedSpaceBefore: true } : {}),
    ...(tabbed ? { hasTabs: true } : {}),
  };
}

/** A hanging first line also tabs to the left margin, where the lines below it start. */
function firstLineTabStops(para: PptxParagraph): PptxTabStop[] | undefined {
  const margin = para.marginLeft ?? 0;
  if ((para.indent ?? 0) >= 0 || margin <= 0) return para.tabStops;
  const stops = [...(para.tabStops ?? []), { posPt: margin, align: "l" as const }];
  return stops.sort((a, b) => a.posPt - b.posPt);
}

/** Room a marker needs before its text when it overflows the hanging space. */
function markerInk(para: PptxParagraph, measure: PptxTextMeasurer): number {
  const size = para.bulletFontSize ?? para.fontSize;
  return para.bulletImagePath ? size * 1.15 : measure(para.listMarker ?? "", size, false);
}

/**
 * Horizontal position of the first line and of the lines below it, and how far left of the
 * first line its marker sits.
 */
function paragraphEdges(para: PptxParagraph, innerX: number, measure: PptxTextMeasurer) {
  const margin = Math.max(0, para.marginLeft ?? 0);
  const start = Math.max(0, margin + (para.indent ?? 0));
  if (!para.listMarker) return { first: innerX + start, rest: innerX + margin, markerGap: 0 };
  const offset = measurePptxBulletOffset(para, measure);
  // `indent` is 0 unless written (#3453), so the marker sits at `marL` and the text follows it.
  const first =
    (para.indent ?? 0) < 0 ? Math.max(margin, start + markerInk(para, measure)) : start + offset;
  return { first: innerX + first, rest: innerX + margin, markerGap: first - start };
}

export function pushParagraphLines(
  para: PptxFlowParagraph,
  innerX: number,
  innerW: number,
  cursorY: number,
  out: PptxLaidOutLine[],
  noWrap: boolean,
  measure: PptxTextMeasurer,
): number {
  const startY = cursorY + (para.spaceBefore ?? 0);
  if (!para.text && (!para.runs || para.runs.length === 0)) {
    return startY + computeLineHeight(para, para.fontSize) + (para.spaceAfter ?? 0);
  }
  const edges = paragraphEdges(para, innerX, measure);
  const marginRight = para.marginRight ?? 0;
  const widthFrom = (left: number) => Math.max(24, innerW - (left - innerX) - marginRight);
  const widths = { first: widthFrom(edges.first), rest: widthFrom(edges.rest) };
  const runs: PptxRun[] = para.runs?.length
    ? para.runs
    : [{ text: para.text, fontSize: para.fontSize, bold: para.bold, color: para.color }];
  let y = startY;
  const unbounded = { first: Number.POSITIVE_INFINITY, rest: Number.POSITIVE_INFINITY };
  const interval = para.defTabSz ?? DEFAULT_PPTX_TAB_INTERVAL_PT;
  const tabs = {
    first: { offset: edges.first - innerX, stops: firstLineTabStops(para), interval },
    rest: { offset: edges.rest - innerX, stops: para.tabStops, interval },
  };
  const wrapped = wrapPptxRuns(runs, noWrap ? unbounded : widths, para.fontSize, measure, tabs);
  for (let idx = 0; idx < wrapped.length; idx++) {
    const entry = wrapped[idx];
    if (!entry) continue;
    const line = buildWrappedLine(para, entry, wrapped[idx - 1], idx, idx === wrapped.length - 1, {
      textLeft: idx === 0 ? edges.first : edges.rest,
      availW: idx === 0 ? widths.first : widths.rest,
      innerX,
      markerGap: edges.markerGap,
      y,
      noWrap,
      measure,
    });
    out.push(line);
    y += line.height;
  }
  return y + (para.spaceAfter ?? 0);
}
