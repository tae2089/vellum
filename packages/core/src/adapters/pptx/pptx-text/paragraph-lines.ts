import { measurePptxBulletOffset, pickPptxLineBulletFields } from "../pptx-bullet-utils.js";
import {
  applyTabStopsToRuns,
  DEFAULT_PPTX_TAB_INTERVAL_PT,
  type PptxTextMeasurer,
} from "../pptx-text-layout.js";
import { computeAlignedLineX } from "../pptx-text-styles.js";
import type { PptxParagraph, PptxRun, PptxTabStop } from "../pptx-types.js";
import type { PptxLaidOutLine } from "../pptx-wrap.js";
import { wrapPptxRuns } from "./wrap-runs.js";

function computeLineHeight(para: PptxParagraph, baseFont: number): number {
  if (para.lineSpacingPts !== undefined && para.lineSpacingPts > 0) {
    return Math.max(para.lineSpacingPts, baseFont);
  }
  return baseFont * 1.35 * (para.lineSpacingPct ?? 1);
}

function buildWrappedLine(
  para: PptxParagraph,
  entry: ReturnType<typeof wrapPptxRuns>[number],
  prev: ReturnType<typeof wrapPptxRuns>[number] | undefined,
  idx: number,
  isLast: boolean,
  geom: {
    textLeft: number;
    availW: number;
    innerX: number;
    markerOffset: number;
    y: number;
    noWrap: boolean;
    measure: PptxTextMeasurer;
  },
): PptxLaidOutLine {
  const lineH = computeLineHeight(para, entry.maxFont || para.fontSize);
  const tabbed = applyTabStopsToRuns(
    entry.runs,
    geom.textLeft - geom.innerX,
    idx === 0 ? firstLineTabStops(para) : para.tabStops,
    para.defTabSz ?? DEFAULT_PPTX_TAB_INTERVAL_PT,
    geom.measure,
  );
  const runs = tabbed ? tabbed.runs : entry.runs;
  const width = tabbed ? tabbed.width : entry.width;
  const text = tabbed ? tabbed.text : entry.runs.map((r) => r.text).join("");
  const startX = tabbed
    ? geom.textLeft
    : computeAlignedLineX(geom.textLeft, geom.availW, width, para.align, geom.noWrap);
  const markerX =
    geom.markerOffset > 0 ? Math.max(geom.innerX, startX - geom.markerOffset) : geom.innerX;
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

/** Horizontal position of the first line and of the lines below it. */
function paragraphEdges(para: PptxParagraph, innerX: number, markerOffset: number) {
  const margin = Math.max(0, para.marginLeft ?? 0);
  if (para.listMarker) {
    const left = innerX + Math.max(margin, markerOffset);
    return { first: left, rest: left };
  }
  const first = Math.max(0, margin + (para.indent ?? 0));
  return { first: innerX + first, rest: innerX + margin };
}

export function pushParagraphLines(
  para: PptxParagraph,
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
  const markerOffset = measurePptxBulletOffset(para, measure);
  const edges = paragraphEdges(para, innerX, markerOffset);
  const widthFrom = (left: number) =>
    noWrap ? Number.POSITIVE_INFINITY : Math.max(24, innerW - (left - innerX));
  const widths = { first: widthFrom(edges.first), rest: widthFrom(edges.rest) };
  const runs: PptxRun[] = para.runs?.length
    ? para.runs
    : [{ text: para.text, fontSize: para.fontSize, bold: para.bold, color: para.color }];
  let y = startY;
  const wrapped = wrapPptxRuns(runs, widths, para.fontSize, measure);
  for (let idx = 0; idx < wrapped.length; idx++) {
    const entry = wrapped[idx];
    if (!entry) continue;
    const line = buildWrappedLine(para, entry, wrapped[idx - 1], idx, idx === wrapped.length - 1, {
      textLeft: idx === 0 ? edges.first : edges.rest,
      availW: idx === 0 ? widths.first : widths.rest,
      innerX,
      markerOffset,
      y,
      noWrap,
      measure,
    });
    out.push(line);
    y += line.height;
  }
  return y + (para.spaceAfter ?? 0);
}
