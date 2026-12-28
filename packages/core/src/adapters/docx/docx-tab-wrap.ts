import { graphemes } from "../../graphemes.js";
import { estimateTextWidth, isCjkCodePoint } from "./docx-metrics.js";
import { eastAsianBoxHeight, isEastAsianBox } from "./docx-para/east-asian-layout.js";
import { groupOfficeLineUnits } from "./docx-para/office-line-break.js";
import { buildTabLeader } from "./docx-para/tab-leader.js";
import { computeDocxLineHeight } from "./docx-style-props.js";
import type { DocxLineSpacing, DocxRun, DocxTabStop } from "./docx-types.js";
import type { PositionedRun } from "./docx-wrap.js";

export interface DocxTabLayoutMetrics {
  scannedChars: number;
  visitedRuns: number;
  tabStopChecks: number;
}

function ensureSortedTabs(tabs: DocxTabStop[]): readonly DocxTabStop[] {
  for (let i = 1; i < tabs.length; i++) {
    if ((tabs[i]?.posPt ?? 0) < (tabs[i - 1]?.posPt ?? 0)) {
      return [...tabs].sort((a, b) => a.posPt - b.posPt);
    }
  }
  return tabs;
}

function measureRunPrefix(
  run: DocxRun,
  offset: number,
  end: number,
  metrics?: DocxTabLayoutMetrics,
): number {
  if (end <= offset) return 0;
  if (metrics) metrics.scannedChars += end - offset;
  return estimateTextWidth(run.text.slice(offset, end), run.style);
}

function measureSegmentUntilTab(
  runs: readonly DocxRun[],
  fromIdx: number,
  fromOffset: number,
  metrics?: DocxTabLayoutMetrics,
): number {
  let width = 0;
  let offset = fromOffset;
  for (let i = fromIdx; i < runs.length; i++) {
    const run = runs[i];
    if (metrics) metrics.visitedRuns += 1;
    if (!run) {
      offset = 0;
      continue;
    }
    const tabPos = run.text.indexOf("\t", offset);
    const segEnd = tabPos >= 0 ? tabPos : run.text.length;
    width += measureRunPrefix(run, offset, segEnd, metrics);
    if (tabPos >= 0) break;
    offset = 0;
  }
  return width;
}

function measureDecimalSegmentWidth(
  runs: readonly DocxRun[],
  fromIdx: number,
  fromOffset: number,
  metrics?: DocxTabLayoutMetrics,
): number {
  let width = 0;
  let offset = fromOffset;
  for (let i = fromIdx; i < runs.length; i++) {
    const run = runs[i];
    if (metrics) metrics.visitedRuns += 1;
    if (!run) {
      offset = 0;
      continue;
    }
    const tabPos = run.text.indexOf("\t", offset);
    const segEnd = tabPos >= 0 ? tabPos : run.text.length;
    const dotPos = run.text.indexOf(".", offset);
    if (dotPos >= 0 && dotPos < segEnd) {
      return width + measureRunPrefix(run, offset, dotPos, metrics);
    }
    width += measureRunPrefix(run, offset, segEnd, metrics);
    if (tabPos >= 0) break;
    offset = 0;
  }
  return width;
}

function measureSegmentForAlign(
  runs: readonly DocxRun[],
  fromIdx: number,
  fromOffset: number,
  align: DocxTabStop["align"],
  metrics?: DocxTabLayoutMetrics,
): number {
  if (align === "left") return 0;
  if (align === "decimal") return measureDecimalSegmentWidth(runs, fromIdx, fromOffset, metrics);
  const segW = measureSegmentUntilTab(runs, fromIdx, fromOffset, metrics);
  return align === "center" ? segW / 2 : segW;
}

function tokenizeFragment(text: string): string[] {
  const tokens: string[] = [];
  let word = "";
  const flush = () => {
    if (word) {
      tokens.push(word);
      word = "";
    }
  };
  for (const ch of graphemes(text)) {
    if (ch === " " || isCjkCodePoint(ch.codePointAt(0) ?? 32)) {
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

interface TabWrapState {
  lines: Array<{ runs: PositionedRun[]; width: number; height: number }>;
  curRuns: PositionedRun[];
  cursorX: number;
  maxFont: number;
  firstWidth: number;
  restWidth: number;
  tabStopIdx: number;
  lastTabAbsX: number;
  lineSpacing?: DocxLineSpacing;
  metrics?: DocxTabLayoutMetrics;
  kinsoku: boolean;
  wordWrap: boolean;
  defaultTabStopPt: number;
}

function activeMaxWidth(st: TabWrapState): number {
  return st.lines.length === 0 ? st.firstWidth : st.restWidth;
}

const TAB_WRAP_EPSILON = 1e-6;

function overflowsTabLine(st: TabWrapState, advance: number): boolean {
  // A tab and its page margin can be mathematically equal but come from different FP operations.
  return st.cursorX + advance > activeMaxWidth(st) + TAB_WRAP_EPSILON;
}

function flushTabLine(st: TabWrapState): void {
  if (st.curRuns.length === 0) return;
  st.lines.push({
    runs: st.curRuns,
    width: st.cursorX,
    height: st.curRuns.reduce(
      (height, run) =>
        st.lineSpacing?.rule === "exact"
          ? height
          : Math.max(height, eastAsianBoxHeight(run.text, run.style)),
      computeDocxLineHeight(st.maxFont, st.lineSpacing),
    ),
  });
  st.curRuns = [];
  st.cursorX = 0;
  st.maxFont = 0;
}

function pushFrag(st: TabWrapState, text: string, width: number, run: DocxRun): void {
  if (!text) return;
  const last = st.curRuns.at(-1);
  if (
    last &&
    !isEastAsianBox(run.style) &&
    text !== "\t" &&
    last.text !== "\t" &&
    Math.abs(last.x + last.width - st.cursorX) < 0.01 &&
    last.style === run.style &&
    last.bookmarks === run.bookmarks &&
    last.hyperlink === run.hyperlink &&
    last.tooltip === run.tooltip &&
    last.footnoteRefId === run.footnoteRefId &&
    last.endnoteRefId === run.endnoteRefId
  ) {
    last.text += text;
    last.width += width;
  } else {
    st.curRuns.push({
      text,
      x: st.cursorX,
      width,
      style: run.style,
      ...(run.bookmarks ? { bookmarks: run.bookmarks } : {}),
      ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
      ...(run.tooltip ? { tooltip: run.tooltip } : {}),
      ...(run.footnoteRefId ? { footnoteRefId: run.footnoteRefId } : {}),
      ...(run.endnoteRefId ? { endnoteRefId: run.endnoteRefId } : {}),
    });
  }
  st.cursorX += width;
  st.maxFont = Math.max(st.maxFont, run.style.fontSize);
}

function breakTabToken(st: TabWrapState, token: string, run: DocxRun): void {
  for (const group of groupOfficeLineUnits(graphemes(token), (unit) => unit, st.kinsoku)) {
    const width = group.reduce((sum, unit) => sum + estimateTextWidth(unit, run.style), 0);
    if (overflowsTabLine(st, width) && st.curRuns.length) flushTabLine(st);
    pushFrag(st, group.join(""), width, run);
  }
}

function appendWrappedText(st: TabWrapState, text: string, run: DocxRun): void {
  if (!text) return;
  if (isEastAsianBox(run.style)) {
    const width = estimateTextWidth(text, run.style);
    if (overflowsTabLine(st, width)) flushTabLine(st);
    pushFrag(st, text, width, run);
    return;
  }
  for (const group of groupOfficeLineUnits(tokenizeFragment(text), (unit) => unit, st.kinsoku)) {
    const token = group.join("");
    const tokenW = group.reduce((sum, unit) => sum + estimateTextWidth(unit, run.style), 0);
    if (!st.wordWrap && token.length > 1 && overflowsTabLine(st, tokenW)) {
      breakTabToken(st, token, run);
      continue;
    }
    if (overflowsTabLine(st, tokenW) && st.curRuns.length > 0) {
      flushTabLine(st);
      if (token === " ") continue;
    }
    if (tokenW > activeMaxWidth(st) + TAB_WRAP_EPSILON && token.length > 1)
      breakTabToken(st, token, run);
    else pushFrag(st, token, tokenW, run);
  }
}

function findNextTabStop(
  st: TabWrapState,
  tabs: readonly DocxTabStop[],
  targetX: number,
): DocxTabStop | undefined {
  let idx = targetX >= st.lastTabAbsX ? st.tabStopIdx : 0;
  while (idx < tabs.length) {
    if (st.metrics) st.metrics.tabStopChecks += 1;
    const stop = tabs[idx];
    if (stop && stop.posPt > targetX) {
      st.tabStopIdx = idx;
      st.lastTabAbsX = targetX;
      return stop;
    }
    idx += 1;
  }
  st.tabStopIdx = tabs.length;
  st.lastTabAbsX = targetX;
  return undefined;
}

function advanceTab(
  st: TabWrapState,
  lineStartOffset: number,
  tabs: readonly DocxTabStop[],
  run: DocxRun,
  runs: readonly DocxRun[],
  nextRunIdx: number,
  nextOffset: number,
): void {
  const stop = run.resolvedTab ?? findNextTabStop(st, tabs, lineStartOffset + st.cursorX + 0.5);
  if (!stop) {
    const absoluteX = lineStartOffset + st.cursorX;
    const interval = st.defaultTabStopPt;
    const next = Math.max(1, Math.floor((absoluteX + 1e-6) / interval) + 1);
    const target = next * interval - lineStartOffset;
    pushFrag(st, "\t", target - st.cursorX, run);
    st.cursorX = target;
    return;
  }
  const alignShift = measureSegmentForAlign(runs, nextRunIdx, nextOffset, stop.align, st.metrics);
  const targetRelX = Math.max(st.cursorX + 4, stop.posPt - lineStartOffset - alignShift);
  const leader = buildTabLeader(
    stop.leader,
    st.cursorX,
    targetRelX - st.cursorX,
    run.style,
    estimateTextWidth,
  );
  if (leader) {
    st.maxFont = Math.max(st.maxFont, run.style.fontSize);
    st.curRuns.push(leader);
  }
  st.cursorX = targetRelX;
}

/**
 * Positions a paragraph containing `\t` according to explicit `w:tabs` stops and wraps
 * overflowing text onto continuation lines starting at the left/hanging indent (#688, #718, #1395).
 */
function processTabbedRun(
  st: TabWrapState,
  runs: readonly DocxRun[],
  runIdx: number,
  tabs: readonly DocxTabStop[],
  firstIndent: number,
  baseIndent: number,
): void {
  const run = runs[runIdx];
  if (st.metrics) st.metrics.visitedRuns += 1;
  if (!run) return;
  let cursor = 0;
  while (cursor <= run.text.length) {
    const tabPos = run.text.indexOf("\t", cursor);
    const segEnd = tabPos >= 0 ? tabPos : run.text.length;
    if (segEnd > cursor) {
      if (st.metrics) st.metrics.scannedChars += segEnd - cursor;
      appendWrappedText(st, run.text.slice(cursor, segEnd), run);
    }
    if (tabPos < 0) break;
    if (st.metrics) st.metrics.scannedChars += 1;
    const nextOffset = tabPos + 1;
    advanceTab(
      st,
      st.lines.length === 0 ? firstIndent : baseIndent,
      tabs,
      run,
      runs,
      runIdx,
      nextOffset,
    );
    cursor = nextOffset;
  }
}

export function layoutTabbedParagraphLines(
  runs: DocxRun[],
  tabs: DocxTabStop[],
  firstIndent: number,
  baseIndent: number,
  firstWidth: number,
  restWidth: number,
  lineSpacing?: DocxLineSpacing,
  metrics?: DocxTabLayoutMetrics,
  kinsoku = true,
  wordWrap = true,
  defaultTabStopPt = 36,
): Array<{ runs: PositionedRun[]; width: number; height: number }> | null {
  if (!runs.some((r) => r.text.includes("\t"))) return null;
  if (runs.some((r) => r.text.includes("\n") || r.style.inline)) return null;
  const sortedTabs = ensureSortedTabs(tabs);
  const st: TabWrapState = {
    lines: [],
    curRuns: [],
    cursorX: 0,
    maxFont: 0,
    firstWidth: Math.max(40, firstWidth),
    restWidth: Math.max(40, restWidth),
    tabStopIdx: 0,
    lastTabAbsX: Number.NEGATIVE_INFINITY,
    kinsoku,
    wordWrap,
    defaultTabStopPt:
      Number.isFinite(defaultTabStopPt) && defaultTabStopPt >= 0.05 ? defaultTabStopPt : 36,
    ...(lineSpacing ? { lineSpacing } : {}),
    ...(metrics ? { metrics } : {}),
  };
  for (let i = 0; i < runs.length; i++) {
    processTabbedRun(st, runs, i, sortedTabs, firstIndent, baseIndent);
  }
  flushTabLine(st);
  return st.lines;
}
