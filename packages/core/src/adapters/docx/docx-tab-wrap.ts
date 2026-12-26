import { estimateTextWidth, isCjkCodePoint } from "./docx-metrics.js";
import { computeDocxLineHeight } from "./docx-style-props.js";
import type { DocxLineSpacing, DocxRun, DocxTabStop } from "./docx-types.js";
import type { PositionedRun } from "./docx-wrap.js";

function leaderCharFor(leader: DocxTabStop["leader"]): string {
  if (leader === "dot") return ".";
  if (leader === "hyphen") return "-";
  if (leader === "underscore") return "_";
  return "";
}

function measureSegmentUntilTab(runs: DocxRun[], fromIdx: number): number {
  let width = 0;
  for (let i = fromIdx; i < runs.length; i++) {
    const run = runs[i];
    if (!run) continue;
    const tabPos = run.text.indexOf("\t");
    const seg = tabPos >= 0 ? run.text.slice(0, tabPos) : run.text;
    width += estimateTextWidth(seg, run.style);
    if (tabPos >= 0) break;
  }
  return width;
}

function measureSegmentForAlign(runs: DocxRun[], align: DocxTabStop["align"]): number {
  if (align === "left") return 0;
  if (align === "decimal") {
    let width = 0;
    for (const run of runs) {
      const tabPos = run.text.indexOf("\t");
      const seg = tabPos >= 0 ? run.text.slice(0, tabPos) : run.text;
      const dotPos = seg.indexOf(".");
      if (dotPos >= 0) return width + estimateTextWidth(seg.slice(0, dotPos), run.style);
      width += estimateTextWidth(seg, run.style);
      if (tabPos >= 0) break;
    }
    return width;
  }
  const segW = measureSegmentUntilTab(runs, 0);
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
  for (const ch of text) {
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
  lineSpacing?: DocxLineSpacing;
}

function activeMaxWidth(st: TabWrapState): number {
  return st.lines.length === 0 ? st.firstWidth : st.restWidth;
}

function flushTabLine(st: TabWrapState): void {
  if (st.curRuns.length === 0) return;
  st.lines.push({
    runs: st.curRuns,
    width: st.cursorX,
    height: computeDocxLineHeight(st.maxFont, st.lineSpacing),
  });
  st.curRuns = [];
  st.cursorX = 0;
  st.maxFont = 11;
}

function pushFrag(st: TabWrapState, text: string, width: number, run: DocxRun): void {
  if (!text) return;
  const last = st.curRuns.at(-1);
  if (
    last &&
    Math.abs(last.x + last.width - st.cursorX) < 0.01 &&
    last.style === run.style &&
    last.hyperlink === run.hyperlink &&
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
      ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
      ...(run.footnoteRefId ? { footnoteRefId: run.footnoteRefId } : {}),
      ...(run.endnoteRefId ? { endnoteRefId: run.endnoteRefId } : {}),
    });
  }
  st.cursorX += width;
  st.maxFont = Math.max(st.maxFont, run.style.fontSize);
}

function breakTabToken(st: TabWrapState, token: string, run: DocxRun): void {
  let buf = "";
  let bufW = 0;
  for (const ch of token) {
    const chW = estimateTextWidth(ch, run.style);
    if (st.cursorX + bufW + chW > activeMaxWidth(st) && (st.curRuns.length > 0 || buf)) {
      pushFrag(st, buf, bufW, run);
      flushTabLine(st);
      buf = "";
      bufW = 0;
    }
    buf += ch;
    bufW += chW;
  }
  pushFrag(st, buf, bufW, run);
}

function appendWrappedText(st: TabWrapState, text: string, run: DocxRun): void {
  if (!text) return;
  for (const token of tokenizeFragment(text)) {
    const tokenW = estimateTextWidth(token, run.style);
    if (st.cursorX + tokenW > activeMaxWidth(st) && st.curRuns.length > 0) {
      flushTabLine(st);
      if (token === " ") continue;
    }
    if (tokenW > activeMaxWidth(st) && token.length > 1) breakTabToken(st, token, run);
    else pushFrag(st, token, tokenW, run);
  }
}

function advanceTab(
  st: TabWrapState,
  lineStartOffset: number,
  tabs: DocxTabStop[],
  run: DocxRun,
  remainingRuns: DocxRun[],
): void {
  const stop = tabs.find((t) => t.posPt > lineStartOffset + st.cursorX + 0.5);
  if (!stop) {
    st.cursorX += run.style.fontSize * 1.6;
    return;
  }
  const alignShift = measureSegmentForAlign(remainingRuns, stop.align);
  const targetRelX = Math.max(st.cursorX + 4, stop.posPt - lineStartOffset - alignShift);
  const gap = targetRelX - st.cursorX;
  const leaderCh = leaderCharFor(stop.leader);
  if (leaderCh && gap > 2) {
    const unitW = Math.max(1.5, estimateTextWidth(leaderCh, run.style));
    const count = Math.floor(gap / unitW);
    if (count > 0) {
      st.curRuns.push({
        text: leaderCh.repeat(Math.min(400, count)),
        x: st.cursorX + 1,
        width: Math.max(0, gap - 2),
        style: { ...run.style, bold: false, italic: false, underline: false, strike: false },
      });
    }
  }
  st.cursorX = targetRelX;
}

/**
 * Positions a paragraph containing `\t` according to explicit `w:tabs` stops and wraps
 * overflowing text onto continuation lines starting at the left/hanging indent (#688, #718).
 */
function processTabbedRun(
  st: TabWrapState,
  runs: DocxRun[],
  i: number,
  tabs: DocxTabStop[],
  firstIndent: number,
  baseIndent: number,
): void {
  const run = runs[i];
  if (!run) return;
  const parts = run.text.split("\t");
  for (let p = 0; p < parts.length; p++) {
    appendWrappedText(st, parts[p] ?? "", run);
    if (p >= parts.length - 1) continue;
    const rest = parts.slice(p + 1).join("\t");
    const remaining: DocxRun[] = [...(rest ? [{ ...run, text: rest }] : []), ...runs.slice(i + 1)];
    advanceTab(st, st.lines.length === 0 ? firstIndent : baseIndent, tabs, run, remaining);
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
): Array<{ runs: PositionedRun[]; width: number; height: number }> | null {
  if (!runs.some((r) => r.text.includes("\t")) || tabs.length === 0) return null;
  if (runs.some((r) => r.text.includes("\n"))) return null;
  const st: TabWrapState = {
    lines: [],
    curRuns: [],
    cursorX: 0,
    maxFont: 11,
    firstWidth: Math.max(40, firstWidth),
    restWidth: Math.max(40, restWidth),
    ...(lineSpacing ? { lineSpacing } : {}),
  };
  for (let i = 0; i < runs.length; i++) {
    processTabbedRun(st, runs, i, tabs, firstIndent, baseIndent);
  }
  flushTabLine(st);
  return st.lines;
}
