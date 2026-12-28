import { graphemes } from "../../graphemes.js";
import { inlineHeight } from "./docx-inline.js";
import { estimateTextWidth } from "./docx-metrics.js";
import { scriptGapAfter, trimTrailingScriptGap } from "./docx-para/auto-script-spacing.js";
import { eastAsianBoxHeight, isAtomicDocxRun } from "./docx-para/east-asian-layout.js";
import { spacedLineHeight, textLineHeight } from "./docx-para/font-line-height.js";
import { groupOfficeLineUnits } from "./docx-para/office-line-break.js";
import { buildTabLeader } from "./docx-para/tab-leader.js";
import { type DocxTabLayoutMetrics, measureSegmentForAlign } from "./docx-para/tab-segments.js";
import { breaksAnywhere } from "./docx-para/wrap-rules.js";
import { rubyExtra } from "./docx-ruby.js";
import type { DocxLineSpacing, DocxRun, DocxTabStop } from "./docx-types.js";
import type { PositionedRun } from "./docx-wrap.js";

export type { DocxTabLayoutMetrics } from "./docx-para/tab-segments.js";

function ensureSortedTabs(tabs: DocxTabStop[]): readonly DocxTabStop[] {
  for (let i = 1; i < tabs.length; i++) {
    if ((tabs[i]?.posPt ?? 0) < (tabs[i - 1]?.posPt ?? 0)) {
      return [...tabs].sort((a, b) => a.posPt - b.posPt);
    }
  }
  return tabs;
}

function tokenizeFragment(text: string, wordWrap: boolean): string[] {
  const tokens: string[] = [];
  let word = "";
  const flush = () => {
    if (word) {
      tokens.push(word);
      word = "";
    }
  };
  for (const ch of graphemes(text)) {
    if (ch === " " || breaksAnywhere(ch.codePointAt(0) ?? 32, wordWrap)) {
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

interface TabbedLine {
  runs: PositionedRun[];
  width: number;
  height: number;
  explicitBreak?: boolean;
}

interface TabWrapState {
  lines: TabbedLine[];
  curRuns: PositionedRun[];
  pendingBreak?: DocxRun;
  cursorX: number;
  /** The height tabs without a leader give the line; they leave no run behind. */
  tabHeight: number;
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

function flushTabLine(st: TabWrapState, breakRun?: DocxRun): void {
  const empty = breakRun ?? st.pendingBreak;
  if (st.curRuns.length === 0 && !empty) return;
  // A line of tabs alone is as tall as the runs of those tabs.
  const sized = st.curRuns.length || !empty ? st.curRuns : [st.pendingBreak ?? empty];
  const exact = st.lineSpacing?.rule === "exact";
  st.lines.push({
    runs: st.curRuns,
    width: trimTrailingScriptGap(st.curRuns, st.cursorX),
    height: st.curRuns.reduce(
      (height, run) =>
        Math.max(height, inlineHeight(run), exact ? 0 : eastAsianBoxHeight(run.text, run.style)),
      spacedLineHeight(Math.max(textLineHeight(sized), st.tabHeight), st.lineSpacing) +
        rubyExtra(st.curRuns),
    ),
    ...(breakRun ? { explicitBreak: true } : {}),
  });
  st.pendingBreak = breakRun;
  st.curRuns = [];
  st.cursorX = 0;
  st.tabHeight = 0;
}

function pushFrag(st: TabWrapState, text: string, width: number, run: DocxRun): void {
  if (!text) return;
  st.pendingBreak = undefined;
  const gap = scriptGapAfter(run, text);
  const last = st.curRuns.at(-1);
  if (
    last &&
    !gap &&
    !last.scriptGapAfter &&
    !run.style.inline &&
    !run.style.ruby &&
    !isAtomicDocxRun(run.style) &&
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
      width: width + gap,
      ...(gap ? { scriptGapAfter: gap } : {}),
      style: run.style,
      ...(run.bookmarks ? { bookmarks: run.bookmarks } : {}),
      ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
      ...(run.tooltip ? { tooltip: run.tooltip } : {}),
      ...(run.footnoteRefId ? { footnoteRefId: run.footnoteRefId } : {}),
      ...(run.endnoteRefId ? { endnoteRefId: run.endnoteRefId } : {}),
    });
  }
  st.cursorX += width + gap;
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
  if (isAtomicDocxRun(run.style) || run.style.ruby) {
    const width = estimateTextWidth(text, run.style);
    if (st.curRuns.length && overflowsTabLine(st, width)) flushTabLine(st);
    pushFrag(st, text, width, run);
    return;
  }
  for (const group of groupOfficeLineUnits(
    tokenizeFragment(text, st.wordWrap),
    (unit) => unit,
    st.kinsoku,
  )) {
    appendTabGroup(st, group, run);
  }
}

function appendTabGroup(st: TabWrapState, group: string[], run: DocxRun): void {
  const token = group.join("");
  const tokenW = group.reduce((sum, unit) => sum + estimateTextWidth(unit, run.style), 0);
  if (!st.wordWrap && token.length > 1 && overflowsTabLine(st, tokenW)) {
    breakTabToken(st, token, run);
    return;
  }
  if (overflowsTabLine(st, tokenW) && st.curRuns.length > 0) {
    flushTabLine(st);
    if (token === " ") return;
  }
  if (tokenW > activeMaxWidth(st) + TAB_WRAP_EPSILON && token.length > 1)
    breakTabToken(st, token, run);
  else pushFrag(st, token, tokenW, run);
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
    st.curRuns.push(leader);
  }
  st.tabHeight = Math.max(st.tabHeight, textLineHeight([{ text: "", style: run.style }]));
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
  if (run.style.inline) {
    const width = run.style.inline.widthPt;
    if (st.curRuns.length && overflowsTabLine(st, width)) flushTabLine(st);
    pushFrag(st, " ", Math.min(width, activeMaxWidth(st)), run);
    return;
  }
  let cursor = 0;
  for (const delimiter of run.text.matchAll(/[\t\n]/g)) {
    appendWrappedText(st, run.text.slice(cursor, delimiter.index), run);
    cursor = delimiter.index + 1;
    if (delimiter[0] === "\n") flushTabLine(st, run);
    else
      advanceTab(
        st,
        st.lines.length === 0 ? firstIndent : baseIndent,
        tabs,
        run,
        runs,
        runIdx,
        cursor,
      );
  }
  appendWrappedText(st, run.text.slice(cursor), run);
  if (st.metrics) st.metrics.scannedChars += run.text.length;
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
): TabbedLine[] | null {
  if (!runs.some((r) => r.text.includes("\t"))) return null;
  const sortedTabs = ensureSortedTabs(tabs);
  const st: TabWrapState = {
    lines: [],
    curRuns: [],
    cursorX: 0,
    tabHeight: 0,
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
