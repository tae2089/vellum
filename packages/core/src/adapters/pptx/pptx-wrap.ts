import { measurePptxBulletOffset, pickPptxLineBulletFields } from "./pptx-bullet-utils.js";
import {
  applyTabStopsToRuns,
  DEFAULT_PPTX_TAB_INTERVAL_PT,
  measurePptxRunText,
  type PptxPositionedRun,
  type PptxTextMeasurer,
} from "./pptx-text-layout.js";
import {
  computeAlignedLineX,
  distributeLinesIntoColumns,
  resolveTextBoxFrame,
} from "./pptx-text-styles.js";
import type { PptxRun, PptxTextBox } from "./pptx-types.js";

export type { PptxPositionedRun, PptxTextMeasurer };

export interface PptxLaidOutLine {
  x: number;
  y: number;
  width: number;
  height: number;
  runs: PptxPositionedRun[];
  text: string;
  align?: PptxTextBox["paragraphs"][number]["align"];
  justifyTargetWidth?: number;
  listMarker?: string;
  bulletColor?: string;
  bulletFontSize?: number;
  bulletImagePath?: string;
  markerX?: number;
  softWrap?: boolean;
  droppedSpaceBefore?: boolean;
  hasTabs?: boolean;
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function estimatePptxTextWidth(text: string, fontSize: number, bold: boolean): number {
  let width = 0;
  for (const ch of text) {
    if (ch === "\n") continue;
    if (ch === "\t") {
      width += fontSize * 1.6;
      continue;
    }
    const code = ch.codePointAt(0) ?? 32;
    if (isCjk(code)) width += fontSize * 0.96;
    else if (ch === " ") width += fontSize * 0.3;
    else width += fontSize * 0.56;
  }
  return bold ? width * 1.06 : width;
}

function tokenizeWrap(text: string): string[] {
  const tokens: string[] = [];
  let word = "";
  const flush = () => {
    if (word) {
      tokens.push(word);
      word = "";
    }
  };
  for (const ch of text) {
    if (ch === "\n" || ch === " " || ch === "\t") {
      flush();
      tokens.push(ch);
      continue;
    }
    if (isCjk(ch.codePointAt(0) ?? 32)) {
      flush();
      tokens.push(ch);
      continue;
    }
    word += ch;
    if (ch === "-") flush();
  }
  flush();
  return tokens;
}

interface ParaWrapState {
  lines: Array<{
    runs: PptxPositionedRun[];
    width: number;
    maxFont: number;
    softWrap?: boolean;
    droppedSpaceBefore?: boolean;
  }>;
  curRuns: PptxPositionedRun[];
  curX: number;
  maxFont: number;
  maxWidth: number;
  curSoftWrap: boolean;
  curDroppedSpace: boolean;
  measure: PptxTextMeasurer;
}

function flushParaLine(st: ParaWrapState): void {
  if (st.curRuns.length === 0) return;
  st.lines.push({
    runs: st.curRuns,
    width: st.curX,
    maxFont: st.maxFont,
    ...(st.curSoftWrap ? { softWrap: true } : {}),
    ...(st.curDroppedSpace ? { droppedSpaceBefore: true } : {}),
  });
  st.curRuns = [];
  st.curX = 0;
  st.maxFont = 0;
  st.curSoftWrap = false;
  st.curDroppedSpace = false;
}

function canMergeRun(last: PptxPositionedRun | undefined, run: PptxRun): last is PptxPositionedRun {
  if (!last) return false;
  return (
    last.fontSize === run.fontSize &&
    last.bold === run.bold &&
    last.italic === run.italic &&
    last.underline === run.underline &&
    last.strike === run.strike &&
    last.baseline === run.baseline &&
    last.highlightColor === run.highlightColor &&
    last.fontFamily === run.fontFamily &&
    last.eastAsiaFont === run.eastAsiaFont &&
    last.csFont === run.csFont &&
    last.letterSpacingPt === run.letterSpacingPt &&
    last.hyperlink === run.hyperlink &&
    last.destSlidePath === run.destSlidePath &&
    last.destSlideIndex === run.destSlideIndex &&
    last.color === run.color
  );
}

function buildPositionedRun(
  text: string,
  x: number,
  width: number,
  run: PptxRun,
): PptxPositionedRun {
  return {
    text,
    x,
    width,
    fontSize: run.fontSize,
    bold: run.bold,
    ...(run.italic ? { italic: true } : {}),
    ...(run.underline ? { underline: true } : {}),
    ...(run.strike ? { strike: true } : {}),
    ...(run.baseline !== undefined ? { baseline: run.baseline } : {}),
    ...(run.highlightColor ? { highlightColor: run.highlightColor } : {}),
    ...(run.fontFamily ? { fontFamily: run.fontFamily } : {}),
    ...(run.eastAsiaFont ? { eastAsiaFont: run.eastAsiaFont } : {}),
    ...(run.csFont ? { csFont: run.csFont } : {}),
    ...(run.letterSpacingPt !== undefined ? { letterSpacingPt: run.letterSpacingPt } : {}),
    ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
    ...(run.destSlidePath ? { destSlidePath: run.destSlidePath } : {}),
    ...(run.destSlideIndex !== undefined ? { destSlideIndex: run.destSlideIndex } : {}),
    color: run.color,
  };
}

function pushFragment(st: ParaWrapState, text: string, width: number, run: PptxRun): void {
  if (!text) return;
  const last = st.curRuns.at(-1);
  if (canMergeRun(last, run)) {
    last.text += text;
    last.width += width;
  } else {
    st.curRuns.push(buildPositionedRun(text, st.curX, width, run));
  }
  st.curX += width;
  st.maxFont = Math.max(st.maxFont, run.fontSize);
}

function runMeasureSize(run: PptxRun): number {
  return run.baseline !== undefined && run.baseline !== 0 ? run.fontSize * 0.65 : run.fontSize;
}

function breakLongToken(st: ParaWrapState, token: string, run: PptxRun): void {
  let buf = "";
  let bufW = 0;
  const sz = runMeasureSize(run);
  for (const ch of token) {
    const chW = measurePptxRunText(ch, sz, run, st.measure);
    if (st.curX + bufW + chW > st.maxWidth && (st.curRuns.length > 0 || buf.length > 0)) {
      pushFragment(st, buf, bufW, run);
      flushParaLine(st);
      st.curSoftWrap = true;
      buf = "";
      bufW = 0;
    }
    buf += ch;
    bufW += chW;
  }
  pushFragment(st, buf, bufW, run);
}

function processPptxWrapToken(st: ParaWrapState, token: string, run: PptxRun): void {
  if (token === "\n") {
    if (st.curRuns.length > 0) flushParaLine(st);
    else st.lines.push({ runs: [], width: 0, maxFont: run.fontSize });
    return;
  }
  const w = measurePptxRunText(token, runMeasureSize(run), run, st.measure);
  if (st.curX + w > st.maxWidth && st.curRuns.length > 0) {
    flushParaLine(st);
    st.curSoftWrap = true;
    if (token === " ") {
      st.curDroppedSpace = true;
      return;
    }
  }
  if (w > st.maxWidth && token.length > 1) breakLongToken(st, token, run);
  else pushFragment(st, token, w, run);
}

function wrapPptxRuns(
  runs: PptxRun[],
  maxWidth: number,
  fallbackFont: number,
  measure: PptxTextMeasurer = estimatePptxTextWidth,
) {
  const st: ParaWrapState = {
    lines: [],
    curRuns: [],
    curX: 0,
    maxFont: 0,
    maxWidth: Number.isFinite(maxWidth) ? Math.max(24, maxWidth) : Number.POSITIVE_INFINITY,
    curSoftWrap: false,
    curDroppedSpace: false,
    measure,
  };
  for (const run of runs) {
    for (const token of tokenizeWrap(run.text)) processPptxWrapToken(st, token, run);
  }
  flushParaLine(st);
  if (st.lines.length === 0) st.lines.push({ runs: [], width: 0, maxFont: fallbackFont });
  return st.lines;
}

function computeLineHeight(para: PptxTextBox["paragraphs"][number], baseFont: number): number {
  if (para.lineSpacingPts !== undefined && para.lineSpacingPts > 0) {
    return Math.max(para.lineSpacingPts, baseFont);
  }
  return baseFont * 1.35 * (para.lineSpacingPct ?? 1);
}

function buildWrappedLine(
  para: PptxTextBox["paragraphs"][number],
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
    para.tabStops,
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

function pushParagraphLines(
  para: PptxTextBox["paragraphs"][number],
  innerX: number,
  innerW: number,
  cursorY: number,
  out: PptxLaidOutLine[],
  noWrap = false,
  measure: PptxTextMeasurer = estimatePptxTextWidth,
): number {
  const startY = cursorY + (para.spaceBefore ?? 0);
  const hasMarker = Boolean(para.listMarker);
  const markerOffset = measurePptxBulletOffset(para, measure);
  const textLeft =
    innerX + Math.max(Math.max(0, para.marginLeft ?? 0), hasMarker ? markerOffset : 0);
  const availW = noWrap ? Number.POSITIVE_INFINITY : Math.max(24, innerW - (textLeft - innerX));
  if (!para.text && (!para.runs || para.runs.length === 0)) {
    return startY + computeLineHeight(para, para.fontSize) + (para.spaceAfter ?? 0);
  }
  const runs: PptxRun[] = para.runs?.length
    ? para.runs
    : [{ text: para.text, fontSize: para.fontSize, bold: para.bold, color: para.color }];
  let y = startY;
  const wrapped = wrapPptxRuns(runs, availW, para.fontSize, measure);
  for (let idx = 0; idx < wrapped.length; idx++) {
    const entry = wrapped[idx];
    if (!entry) continue;
    const line = buildWrappedLine(para, entry, wrapped[idx - 1], idx, idx === wrapped.length - 1, {
      textLeft,
      availW,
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

/** Lays out all paragraphs inside a PPTX text box with real font measurement, spacing, columns, vertical text & alignment (#669, #1574, #1588, #1612). */
export function layoutPptxTextBoxLines(
  box: PptxTextBox,
  measure: PptxTextMeasurer = estimatePptxTextWidth,
): PptxLaidOutLine[] {
  const f = resolveTextBoxFrame(box);
  const out: PptxLaidOutLine[] = [];
  let cursorY = f.startY;
  for (const para of box.paragraphs) {
    cursorY = pushParagraphLines(
      para,
      f.innerX,
      f.colW,
      cursorY,
      out,
      Boolean(box.noWrap),
      measure,
    );
  }
  if (f.cols > 1 && out.length > 1) {
    distributeLinesIntoColumns(out, f.startY, f.innerH, f.colW, f.colGap, f.cols);
    return out;
  }
  const contentH = cursorY - f.startY;
  if (out.length > 0 && contentH < f.innerH) {
    const shift =
      box.anchor === "ctr"
        ? (f.innerH - contentH) / 2
        : box.anchor === "b"
          ? f.innerH - contentH
          : 0;
    if (shift > 0) for (const line of out) line.y += shift;
  }
  return out;
}

/** Wraps plain text for a PPTX table cell without horizontal squashing. */
export function wrapPptxCellText(
  text: string,
  maxWidth: number,
  fontSize: number,
  bold: boolean,
): string[] {
  const wrapped = wrapPptxRuns([{ text, fontSize, bold, color: "#0f172a" }], maxWidth, fontSize);
  return wrapped.map((entry) => entry.runs.map((r) => r.text).join(""));
}
