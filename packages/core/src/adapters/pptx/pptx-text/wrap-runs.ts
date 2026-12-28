import { graphemes } from "../../../graphemes.js";
import type { PptxResolvedLink } from "../pptx-links.js";
import {
  applyTabStopsToRuns,
  measurePptxRunText,
  type PptxPositionedRun,
  type PptxTextMeasurer,
} from "../pptx-text-layout.js";
import type { PptxRun, PptxTabStop } from "../pptx-types.js";
import { mathOf } from "./math-run.js";

/** Where a line starts and which tab stops apply to it, both from the text box inset. */
export interface PptxLineTabs {
  offset: number;
  stops: PptxTabStop[] | undefined;
  interval: number;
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
  // One token or break unit per grapheme cluster, so emoji and jamo stay whole (#2888).
  for (const ch of graphemes(text)) {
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
  firstWidth: number;
  restWidth: number;
  curSoftWrap: boolean;
  curDroppedSpace: boolean;
  tabs: { first: PptxLineTabs; rest: PptxLineTabs } | undefined;
  measure: PptxTextMeasurer;
}

/** Spaces at an automatic wrap point hang past the line, so alignment must not count them. */
function trailingSpaceWidth(runs: PptxPositionedRun[], measure: PptxTextMeasurer): number {
  let width = 0;
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    if (!run) break;
    const spaces = / *$/.exec(run.text)?.[0] ?? "";
    width += measurePptxRunText(spaces, runMeasureSize(run), run, measure);
    if (spaces.length < run.text.length) break;
  }
  return width;
}

function flushParaLine(st: ParaWrapState, wrapped = false): void {
  if (st.curRuns.length === 0) return;
  st.lines.push({
    runs: st.curRuns,
    width: wrapped ? st.curX - trailingSpaceWidth(st.curRuns, st.measure) : st.curX,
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

/** The first line of a paragraph may be indented differently from the ones below it. */
function lineLimit(st: ParaWrapState): number {
  return st.lines.length === 0 ? st.firstWidth : st.restWidth;
}

function clampWidth(width: number): number {
  return Number.isFinite(width) ? Math.max(24, width) : Number.POSITIVE_INFINITY;
}

/** The line with its tabs laid out, or null when it has none or is not wrapped at all. */
function tabbedLine(st: ParaWrapState, runs: PptxPositionedRun[]) {
  const tabs = st.lines.length === 0 ? st.tabs?.first : st.tabs?.rest;
  if (!tabs || !Number.isFinite(lineLimit(st))) return null;
  const line = applyTabStopsToRuns(runs, tabs.offset, tabs.stops, tabs.interval, st.measure);
  if (!line) return null;
  // A right tab written past the text area asks for the text to end there.
  const rightStops = (tabs.stops ?? []).filter((stop) => stop.align === "r");
  const limit = Math.max(lineLimit(st), ...rightStops.map((stop) => stop.posPt - tabs.offset));
  return { width: line.width, limit };
}

/** Whether adding a token would push the line past its width, counting real tab advances. */
function overflows(st: ParaWrapState, token: string, width: number, run: PptxRun): boolean {
  const next = buildPositionedRun(token, st.curX, width, run);
  const line = tabbedLine(st, [...st.curRuns, next]);
  if (line) return line.width > line.limit + 0.01;
  return st.curX + width > lineLimit(st);
}

function canMergeRun(last: PptxPositionedRun | undefined, run: PptxRun): last is PptxPositionedRun {
  if (!last) return false;
  return (
    last.fontSize === run.fontSize &&
    last.bold === run.bold &&
    last.italic === run.italic &&
    last.paint === run.paint &&
    last.underline === run.underline &&
    last.strike === run.strike &&
    last.baseline === run.baseline &&
    last.highlightColor === run.highlightColor &&
    last.fontFamily === run.fontFamily &&
    last.eastAsiaFont === run.eastAsiaFont &&
    last.csFont === run.csFont &&
    last.letterSpacingPt === run.letterSpacingPt &&
    last.hyperlink === run.hyperlink &&
    (last as PptxResolvedLink).tooltip === (run as PptxResolvedLink).tooltip &&
    last.destSlidePath === run.destSlidePath &&
    last.destSlideIndex === run.destSlideIndex &&
    last.color === run.color &&
    mathOf(last) === mathOf(run)
  );
}

function buildPositionedRun(
  text: string,
  x: number,
  width: number,
  run: PptxRun,
): PptxPositionedRun {
  return { ...run, text, x, width };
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
  const tabExtra = () => (tabbedLine(st, st.curRuns)?.width ?? st.curX) - st.curX;
  let extra = tabExtra();
  for (const ch of graphemes(token)) {
    const chW = measurePptxRunText(ch, sz, run, st.measure);
    if (st.curX + extra + bufW + chW > lineLimit(st) && (st.curRuns.length > 0 || buf.length > 0)) {
      pushFragment(st, buf, bufW, run);
      flushParaLine(st, true);
      st.curSoftWrap = true;
      buf = "";
      bufW = 0;
      extra = 0;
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
  if (st.curRuns.length > 0 && overflows(st, token, w, run)) {
    flushParaLine(st, true);
    st.curSoftWrap = true;
    if (token === " ") {
      st.curDroppedSpace = true;
      return;
    }
  }
  if (w > lineLimit(st) && token.length > 1 && !mathOf(run)) breakLongToken(st, token, run);
  else pushFragment(st, token, w, run);
}

export function wrapPptxRuns(
  runs: PptxRun[],
  widths: { first: number; rest: number },
  fallbackFont: number,
  measure: PptxTextMeasurer = estimatePptxTextWidth,
  tabs?: { first: PptxLineTabs; rest: PptxLineTabs },
) {
  const st: ParaWrapState = {
    lines: [],
    curRuns: [],
    curX: 0,
    maxFont: 0,
    firstWidth: clampWidth(widths.first),
    restWidth: clampWidth(widths.rest),
    curSoftWrap: false,
    curDroppedSpace: false,
    tabs,
    measure,
  };
  for (const run of runs) {
    // A formula is painted as one piece, so it is never broken.
    const tokens = mathOf(run) ? [run.text] : tokenizeWrap(run.text);
    for (const token of tokens) processPptxWrapToken(st, token, run);
  }
  flushParaLine(st);
  if (st.lines.length === 0) st.lines.push({ runs: [], width: 0, maxFont: fallbackFont });
  return st.lines;
}
