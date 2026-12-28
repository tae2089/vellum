import { graphemes } from "../../graphemes.js";
import { inlineHeight } from "./docx-inline.js";
import { estimateTextWidth, isCjkCodePoint } from "./docx-metrics.js";
import { rubyExtra } from "./docx-ruby.js";
import { computeDocxLineHeight } from "./docx-style-props.js";
import type { DocxAlign, DocxLineSpacing, DocxRun, DocxRunStyle } from "./docx-types.js";

export { estimateTextWidth };

export interface PositionedRun {
  text: string;
  x: number;
  width: number;
  style: DocxRunStyle;
  hyperlink?: string;
  bookmarks?: string[];
  footnoteRefId?: string;
  endnoteRefId?: string;
}

export function toAlignedOffset(align: DocxAlign, contentWidth: number, lineWidth: number): number {
  if (align === "center") return Math.max(0, (contentWidth - lineWidth) / 2);
  if (align === "right") return Math.max(0, contentWidth - lineWidth);
  return 0;
}

/** Splits run text into line-breakable tokens: newlines, whitespace, CJK chars, and hyphen-split words. */
function tokenizeWrapText(text: string): string[] {
  const tokens: string[] = [];
  let word = "";
  const flushWord = () => {
    if (word) {
      tokens.push(word);
      word = "";
    }
  };
  for (const ch of graphemes(text)) {
    if (ch === "\n" || ch === "\r\n" || ch === " " || ch === "\t") {
      flushWord();
      tokens.push(ch === "\r\n" ? "\n" : ch);
      continue;
    }
    if (isCjkCodePoint(ch.codePointAt(0) ?? 32)) {
      flushWord();
      tokens.push(ch);
      continue;
    }
    word += ch;
    if (ch === "-") flushWord();
  }
  flushWord();
  return tokens;
}

interface WrapLineState {
  lines: {
    runs: PositionedRun[];
    width: number;
    height: number;
    explicitBreak?: boolean;
    joinBefore?: "\n" | " " | "";
    trailingSpaces?: { count: number; width: number };
  }[];
  curRuns: PositionedRun[];
  curX: number;
  curMaxFont: number;
  firstMax: number;
  restMax: number;
  curJoinBefore: "\n" | " " | "";
  trailingBreakFont?: number;
  trailingSpaces: { count: number; width: number };
  lineSpacing?: DocxLineSpacing;
}

function currentSafeMax(st: WrapLineState): number {
  return st.lines.length === 0 ? st.firstMax : st.restMax;
}

function flushWrapLine(st: WrapLineState, explicitBreak = false, emptyFont?: number): void {
  if (st.curRuns.length === 0 && emptyFont === undefined) return;
  const font = st.curRuns.length > 0 ? st.curMaxFont : (emptyFont ?? st.curMaxFont);
  st.lines.push({
    runs: st.curRuns,
    width: st.curX,
    height: st.curRuns.reduce(
      (h, r) => Math.max(h, inlineHeight(r)),
      computeDocxLineHeight(font, st.lineSpacing) + rubyExtra(st.curRuns),
    ),
    joinBefore: st.curJoinBefore,
    ...(explicitBreak ? { explicitBreak: true } : {}),
    ...(!explicitBreak && st.trailingSpaces.count ? { trailingSpaces: st.trailingSpaces } : {}),
  });
  st.trailingSpaces = { count: 0, width: 0 };
  st.curRuns = [];
  st.curX = 0;
  st.curMaxFont = 0;
  st.curJoinBefore = explicitBreak ? "\n" : "";
}

function appendRunFragment(st: WrapLineState, text: string, width: number, run: DocxRun): void {
  if (!text) return;
  st.trailingBreakFont = undefined;
  if (text === " " && !run.style.ruby && !run.style.inline) {
    st.trailingSpaces.count++;
    st.trailingSpaces.width += width;
  } else {
    st.trailingSpaces.count = 0;
    st.trailingSpaces.width = 0;
  }
  const last = st.curRuns.at(-1);
  if (
    last &&
    last.style === run.style &&
    last.bookmarks === run.bookmarks &&
    last.hyperlink === run.hyperlink &&
    last.footnoteRefId === run.footnoteRefId &&
    last.endnoteRefId === run.endnoteRefId
  ) {
    last.text += text;
    last.width += width;
  } else {
    st.curRuns.push({
      text,
      x: st.curX,
      width,
      style: run.style,
      ...(run.bookmarks ? { bookmarks: run.bookmarks } : {}),
      ...(run.hyperlink ? { hyperlink: run.hyperlink } : {}),
      ...(run.footnoteRefId ? { footnoteRefId: run.footnoteRefId } : {}),
      ...(run.endnoteRefId ? { endnoteRefId: run.endnoteRefId } : {}),
    });
  }
  st.curX += width;
  st.curMaxFont = Math.max(st.curMaxFont, run.style.fontSize);
}

function breakOversizedToken(st: WrapLineState, token: string, run: DocxRun): void {
  let buf = "";
  let bufW = 0;
  for (const ch of graphemes(token)) {
    const chW = estimateTextWidth(ch, run.style);
    if (st.curX + bufW + chW > currentSafeMax(st) && (st.curRuns.length > 0 || buf.length > 0)) {
      appendRunFragment(st, buf, bufW, run);
      flushWrapLine(st);
      buf = "";
      bufW = 0;
    }
    buf += ch;
    bufW += chW;
  }
  appendRunFragment(st, buf, bufW, run);
}

function processWrapToken(st: WrapLineState, token: string, run: DocxRun): void {
  if (token === "\n") {
    flushWrapLine(st, true, run.style.fontSize);
    st.trailingBreakFont = run.style.fontSize;
    return;
  }
  const tokenW = estimateTextWidth(token, run.style);
  const safeMax = currentSafeMax(st);
  if (st.curX + tokenW > safeMax && st.curRuns.length > 0) {
    flushWrapLine(st);
    if (token === " ") {
      st.curJoinBefore = " ";
      return;
    }
  }
  if (!run.style.ruby && tokenW > currentSafeMax(st) && token.length > 1) {
    breakOversizedToken(st, token, run);
  } else {
    appendRunFragment(st, token, tokenW, run);
  }
}

function fitRun(run: DocxRun): DocxRun {
  const target = run.style.fitWidthPt;
  if (!target || !run.text) return run;
  const style = { ...run.style, charScalePct: 100, charSpacingPt: 0 };
  const natural = estimateTextWidth(run.text, style);
  if (natural <= 0) return run;
  style.charScalePct = (100 * target) / natural;
  return { ...run, style };
}

export function wrapRuns(
  runs: DocxRun[],
  maxWidth: number,
  firstLineMaxWidth = maxWidth,
  lineSpacing?: DocxLineSpacing,
): {
  runs: PositionedRun[];
  width: number;
  height: number;
  explicitBreak?: boolean;
  joinBefore?: "\n" | " " | "";
  trailingSpaces?: { count: number; width: number };
}[] {
  const st: WrapLineState = {
    lines: [],
    curRuns: [],
    curX: 0,
    curMaxFont: 0,
    firstMax: Math.max(40, firstLineMaxWidth),
    restMax: Math.max(40, maxWidth),
    curJoinBefore: "\n",
    trailingSpaces: { count: 0, width: 0 },
    ...(lineSpacing ? { lineSpacing } : {}),
  };

  for (const source of runs) {
    const run = fitRun(source);
    if (run.style.inline) {
      const width = run.style.inline.widthPt;
      if (st.curX + width > currentSafeMax(st)) flushWrapLine(st);
      appendRunFragment(st, " ", Math.min(width, currentSafeMax(st)), run);
      continue;
    }
    for (const token of run.style.ruby ? [run.text] : tokenizeWrapText(run.text)) {
      processWrapToken(st, token, run);
    }
  }
  // A terminal manual break starts a line for the paragraph mark, even without text.
  flushWrapLine(st, true, st.trailingBreakFont);
  return st.lines;
}
