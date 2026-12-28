import { graphemes } from "../../graphemes.js";
import { inlineHeight } from "./docx-inline.js";
import { estimateTextWidth } from "./docx-metrics.js";
import { scriptGapAfter, trimTrailingScriptGap } from "./docx-para/auto-script-spacing.js";
import { eastAsianBoxHeight, isAtomicDocxRun } from "./docx-para/east-asian-layout.js";
import { spacedLineHeight, textLineHeight } from "./docx-para/font-line-height.js";
import { groupOfficeLineUnits } from "./docx-para/office-line-break.js";
import { breaksAnywhere, fitsByTightening, joinsWord } from "./docx-para/wrap-rules.js";
import { rubyExtra } from "./docx-ruby.js";
import type { DocxAlign, DocxLineSpacing, DocxRun, DocxRunStyle } from "./docx-types.js";

export { estimateTextWidth };

export interface PositionedRun {
  text: string;
  x: number;
  width: number;
  style: DocxRunStyle;
  hyperlink?: string;
  tooltip?: string;
  heavyTabLeader?: boolean;
  scriptGapAfter?: number;
  /** Additional vertical shift from paragraph text alignment, in points. */
  baselineShift?: number;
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
function tokenizeWrapText(text: string, wordWrap: boolean): string[] {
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
    if (breaksAnywhere(ch.codePointAt(0) ?? 32, wordWrap)) {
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
  firstMax: number;
  restMax: number;
  curJoinBefore: "\n" | " " | "";
  /** The run of a manual break, which sets the height of an empty line after it. */
  trailingBreak?: DocxRun;
  trailingSpaces: { count: number; width: number };
  lineSpacing?: DocxLineSpacing;
  kinsoku: boolean;
  wordWrap: boolean;
  justified: boolean;
}

function currentSafeMax(st: WrapLineState): number {
  return st.lines.length === 0 ? st.firstMax : st.restMax;
}

/** Whether text of this width goes on the current line, by narrowing its spaces if need be. */
function fitsLine(st: WrapLineState, width: number): boolean {
  const over = st.curX + width - currentSafeMax(st);
  if (over <= 0) return true;
  if (!st.justified || !st.trailingSpaces.count) return false;
  const spaces = { count: 0, width: 0 };
  for (const { text, style } of st.curRuns) {
    const count = text.split(" ").length - 1;
    spaces.count += count;
    if (count) spaces.width += count * estimateTextWidth(" ", style);
  }
  return fitsByTightening(over, spaces, st.trailingSpaces.width + width - over);
}

function flushWrapLine(st: WrapLineState, explicitBreak = false, breakRun?: DocxRun): void {
  if (st.curRuns.length === 0 && !breakRun) return;
  const sized = st.curRuns.length || !breakRun ? st.curRuns : [breakRun];
  st.lines.push({
    runs: st.curRuns,
    width: trimTrailingScriptGap(st.curRuns, st.curX),
    height: st.curRuns.reduce(
      (h, r) =>
        Math.max(
          h,
          inlineHeight(r),
          st.lineSpacing?.rule === "exact" ? 0 : eastAsianBoxHeight(r.text, r.style),
        ),
      spacedLineHeight(textLineHeight(sized), st.lineSpacing) + rubyExtra(st.curRuns),
    ),
    joinBefore: st.curJoinBefore,
    ...(explicitBreak ? { explicitBreak: true } : {}),
    ...(!explicitBreak && st.trailingSpaces.count ? { trailingSpaces: st.trailingSpaces } : {}),
  });
  st.trailingSpaces = { count: 0, width: 0 };
  st.curRuns = [];
  st.curX = 0;
  st.curJoinBefore = explicitBreak ? "\n" : "";
}

function trackTrailingSpace(st: WrapLineState, text: string, width: number, run: DocxRun): void {
  if (text === " " && !run.style.ruby && !run.style.inline) {
    st.trailingSpaces.count++;
    st.trailingSpaces.width += width;
  } else {
    st.trailingSpaces.count = 0;
    st.trailingSpaces.width = 0;
  }
}

function appendRunFragment(st: WrapLineState, text: string, width: number, run: DocxRun): void {
  if (!text) return;
  st.trailingBreak = undefined;
  trackTrailingSpace(st, text, width, run);
  const gap = scriptGapAfter(run, text);
  const last = st.curRuns.at(-1);
  if (
    last &&
    !gap &&
    !last.scriptGapAfter &&
    !isAtomicDocxRun(run.style) &&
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
      x: st.curX,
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
  st.curX += width + gap;
}

interface WrapToken {
  text: string;
  run: DocxRun;
}

function* tokenGraphemes(tokens: WrapToken[]): Iterable<WrapToken> {
  for (const { text, run } of tokens) {
    for (const grapheme of run.style.ruby ? [text] : graphemes(text)) yield { text: grapheme, run };
  }
}

function measureWrapGroup(tokens: WrapToken[]) {
  let width = 0;
  const measured = tokens.map((token, index) => {
    const advance = estimateTextWidth(token.text, token.run.style);
    // The last gap is charged only if another group fits after it.
    width += advance + (index === tokens.length - 1 ? 0 : scriptGapAfter(token.run, token.text));
    return { ...token, advance };
  });
  return { width, measured };
}

function appendMeasuredGroup(st: WrapLineState, group: ReturnType<typeof measureWrapGroup>): void {
  if (!fitsLine(st, group.width) && st.curRuns.length) flushWrapLine(st);
  for (const { text, run, advance } of group.measured) appendRunFragment(st, text, advance, run);
}

function breakOversizedGroup(st: WrapLineState, tokens: WrapToken[]): void {
  for (const group of groupOfficeLineUnits(
    tokenGraphemes(tokens),
    (token) => token.text,
    st.kinsoku,
  )) {
    appendMeasuredGroup(st, measureWrapGroup(group));
  }
}

function processWrapToken(st: WrapLineState, token: string, run: DocxRun): void {
  if (token === "\n") {
    flushWrapLine(st, true, run);
    st.trailingBreak = run;
    return;
  }
  const tokenW = estimateTextWidth(token, run.style);
  const safeMax = currentSafeMax(st);
  if (isAtomicDocxRun(run.style)) {
    if (st.curX + tokenW > safeMax && st.curRuns.length > 0) flushWrapLine(st);
    appendRunFragment(st, token, tokenW, run);
    return;
  }
  if (!st.wordWrap && !run.style.ruby && token.length > 1 && st.curX + tokenW > safeMax) {
    breakOversizedGroup(st, [{ text: token, run }]);
    return;
  }
  const fits = token === " " ? st.curX + tokenW <= safeMax : fitsLine(st, tokenW);
  if (!fits && st.curRuns.length > 0) {
    flushWrapLine(st);
    if (token === " ") {
      st.curJoinBefore = " ";
      return;
    }
  }
  if (!run.style.ruby && tokenW > currentSafeMax(st) && token.length > 1) {
    breakOversizedGroup(st, [{ text: token, run }]);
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

function* wrapTokens(runs: DocxRun[], wordWrap: boolean): Iterable<WrapToken> {
  for (const source of runs) {
    const run = fitRun(source);
    if (run.style.inline || run.style.ruby) yield { text: run.text, run };
    else if (isAtomicDocxRun(run.style)) {
      for (const text of run.text.split(/([\n\t])/u)) if (text) yield { text, run };
    } else for (const text of tokenizeWrapText(run.text, wordWrap)) yield { text, run };
  }
}

function lineEdgeText({ text, run }: WrapToken): string {
  return run.style.inline || isAtomicDocxRun(run.style) || text === "\n" || text === "\t"
    ? ""
    : text;
}

function processWrapGroup(st: WrapLineState, tokens: WrapToken[]): void {
  const first = tokens[0];
  if (!first) return;
  if (tokens.length === 1) {
    if (first.run.style.inline) {
      const width = first.run.style.inline.widthPt;
      if (st.curX + width > currentSafeMax(st)) flushWrapLine(st);
      appendRunFragment(st, " ", Math.min(width, currentSafeMax(st)), first.run);
    } else processWrapToken(st, first.text, first.run);
    return;
  }
  const group = measureWrapGroup(tokens);
  if (!st.wordWrap && st.curX + group.width > currentSafeMax(st)) {
    breakOversizedGroup(st, tokens);
    return;
  }
  if (!fitsLine(st, group.width) && st.curRuns.length) flushWrapLine(st);
  if (group.width > currentSafeMax(st)) breakOversizedGroup(st, tokens);
  else appendMeasuredGroup(st, group);
}

/** A word may change its format halfway; it is still one word to wrap. */
function* joinSplitWords(groups: Iterable<WrapToken[]>, wordWrap: boolean): Iterable<WrapToken[]> {
  let held: WrapToken[] = [];
  for (const group of groups) {
    const last = held.at(-1);
    const [first] = group;
    const inside =
      last &&
      first &&
      last.run !== first.run &&
      !last.run.style.ruby &&
      !first.run.style.ruby &&
      joinsWord(lineEdgeText(last), lineEdgeText(first), wordWrap);
    if (inside) {
      held = [...held, ...group];
      continue;
    }
    if (held.length) yield held;
    held = group;
  }
  if (held.length) yield held;
}

export function wrapRuns(
  runs: DocxRun[],
  maxWidth: number,
  firstLineMaxWidth = maxWidth,
  lineSpacing?: DocxLineSpacing,
  kinsoku = true,
  wordWrap = true,
  justified = false,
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
    firstMax: Math.max(40, firstLineMaxWidth),
    restMax: Math.max(40, maxWidth),
    curJoinBefore: "\n",
    trailingSpaces: { count: 0, width: 0 },
    kinsoku,
    wordWrap,
    justified,
    ...(lineSpacing ? { lineSpacing } : {}),
  };

  for (const group of joinSplitWords(
    groupOfficeLineUnits(wrapTokens(runs, wordWrap), lineEdgeText, kinsoku),
    wordWrap,
  )) {
    processWrapGroup(st, group);
  }
  // A terminal manual break starts a line for the paragraph mark, even without text.
  flushWrapLine(st, true, st.trailingBreak);
  return st.lines;
}
