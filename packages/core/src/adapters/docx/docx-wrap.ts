import type { DocxAlign, DocxRun, DocxRunStyle } from "./docx-types.js";

export interface PositionedRun {
  text: string;
  x: number;
  width: number;
  style: DocxRunStyle;
  hyperlink?: string;
  footnoteRefId?: string;
  endnoteRefId?: string;
}

function isCjk(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x3000 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

export function estimateTextWidth(text: string, style: DocxRunStyle): number {
  let width = 0;
  for (const ch of text) {
    if (ch === "\n") continue;
    if (ch === "\t") {
      width += style.fontSize * 1.6;
      continue;
    }
    const code = ch.codePointAt(0) ?? 32;
    if (isCjk(code)) width += style.fontSize * 0.96;
    else if (ch === " ") width += style.fontSize * 0.3;
    else width += style.fontSize * 0.56;
  }
  return style.bold ? width * 1.06 : width;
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
  for (const ch of text) {
    if (ch === "\n" || ch === " " || ch === "\t") {
      flushWord();
      tokens.push(ch);
      continue;
    }
    if (isCjk(ch.codePointAt(0) ?? 32)) {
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
  lines: { runs: PositionedRun[]; width: number; height: number }[];
  curRuns: PositionedRun[];
  curX: number;
  curMaxFont: number;
  safeMax: number;
}

function flushWrapLine(st: WrapLineState): void {
  if (st.curRuns.length === 0) return;
  st.lines.push({ runs: st.curRuns, width: st.curX, height: st.curMaxFont * 1.45 });
  st.curRuns = [];
  st.curX = 0;
  st.curMaxFont = 11;
}

function appendRunFragment(st: WrapLineState, text: string, width: number, run: DocxRun): void {
  if (!text) return;
  const last = st.curRuns.at(-1);
  if (
    last &&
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
      x: st.curX,
      width,
      style: run.style,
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
  for (const ch of token) {
    const chW = estimateTextWidth(ch, run.style);
    if (st.curX + bufW + chW > st.safeMax && (st.curRuns.length > 0 || buf.length > 0)) {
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
    if (st.curRuns.length > 0) flushWrapLine(st);
    else st.lines.push({ runs: [], width: 0, height: run.style.fontSize * 1.45 });
    return;
  }
  const tokenW = estimateTextWidth(token, run.style);
  if (st.curX + tokenW > st.safeMax && st.curRuns.length > 0) {
    flushWrapLine(st);
    if (token === " ") return;
  }
  if (tokenW > st.safeMax && token.length > 1) {
    breakOversizedToken(st, token, run);
  } else {
    appendRunFragment(st, token, tokenW, run);
  }
}

export function wrapRuns(
  runs: DocxRun[],
  maxWidth: number,
): { runs: PositionedRun[]; width: number; height: number }[] {
  const st: WrapLineState = {
    lines: [],
    curRuns: [],
    curX: 0,
    curMaxFont: 11,
    safeMax: Math.max(40, maxWidth),
  };

  for (const run of runs) {
    for (const token of tokenizeWrapText(run.text)) {
      processWrapToken(st, token, run);
    }
  }
  flushWrapLine(st);
  return st.lines;
}
