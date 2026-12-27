import { VellumError } from "./errors.js";
import {
  extractPdfToMarkdown,
  extractPdfToReflowHtml,
  extractPdfToSvg,
} from "./pdf-convert-export.js";
import {
  type ConvertScanStats,
  headingSizeDelta,
  MAX_CONVERT_INPUT_CHARS,
} from "./pdf-convert-inline.js";
import { decodeHtmlEntities, type FormattedTextLine, type TextRun } from "./pdf-convert-text.js";

export { extractPdfToMarkdown, extractPdfToReflowHtml, extractPdfToSvg };

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "tr",
  "section",
  "article",
  "aside",
  "header",
  "footer",
  "nav",
  "main",
  "blockquote",
  "figure",
  "figcaption",
  "address",
  "details",
  "summary",
  "fieldset",
  "legend",
  "form",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "caption",
  "dl",
  "dt",
  "dd",
  "hr",
]);

const SKIP_CONTENT_TAGS = new Set(["head", "style", "script"]);

const HEADING_LEVELS: Record<string, number> = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 };

const HTML_DECODE_OPTS = { preserveInvalidNumeric: true } as const;

/** Throws `VellumError` when conversion input exceeds `MAX_CONVERT_INPUT_CHARS` (#1490). */
export function assertConvertInputLimit(input: string, format: "HTML" | "Markdown" | "CSV"): void {
  if (input.length > MAX_CONVERT_INPUT_CHARS) {
    throw new VellumError(
      "PDF_DATA_LIMIT_EXCEEDED",
      `${format} input length (${input.length}) exceeds maximum allowed limit (${MAX_CONVERT_INPUT_CHARS}).`,
      { details: { length: input.length, limit: MAX_CONVERT_INPUT_CHARS, format } },
    );
  }
}

function findHtmlTagEnd(html: string, start: number, stats?: ConvertScanStats): number {
  let quote = "";
  for (let i = start + 1; i < html.length; i++) {
    if (stats) stats.steps += 1;
    const ch = html[i] ?? "";
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i;
  }
  return -1;
}

function isClosingTagBoundary(ch: string | undefined): boolean {
  return ch === ">" || ch === "/" || (ch !== undefined && /\s/.test(ch));
}

function findClosingTagEnd(
  html: string,
  from: number,
  tagName: string,
  stats?: ConvertScanStats,
): number {
  const len = tagName.length;
  let pos = from;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) return -1;
    if (stats) stats.steps += 1;
    if (
      html[lt + 1] === "/" &&
      html.slice(lt + 2, lt + 2 + len).toLowerCase() === tagName &&
      isClosingTagBoundary(html[lt + 2 + len])
    ) {
      const gt = findHtmlTagEnd(html, lt, stats);
      return gt >= 0 ? gt + 1 : -1;
    }
    pos = lt + 1;
  }
  return -1;
}

function isRealHtmlTagStart(html: string, lt: number): boolean {
  const next = html[lt + 1];
  if (!next) return false;
  if (next === "/" || next === "!") return true;
  return /[a-zA-Z]/.test(next);
}

function pushTextRun(runs: TextRun[], text: string, bold: boolean): void {
  if (!text) return;
  const last = runs.at(-1);
  if (last && Boolean(last.bold) === bold) last.text += text;
  else runs.push(bold ? { text, bold: true } : { text });
}

interface HtmlListEntry {
  ordered: boolean;
  nextIndex: number;
}

interface HtmlBuildState {
  lines: FormattedTextLine[];
  runs: TextRun[];
  size: number;
  baseSize: number;
  boldDepth: number;
  headingBold: boolean;
  preDepth: number;
  preJustOpened: boolean;
  listStack: HtmlListEntry[];
}

function trimTrailingRunWhitespace(runs: TextRun[]): void {
  while (runs.length > 0) {
    const last = runs.at(-1);
    if (!last) break;
    const trimmed = last.text.trimEnd();
    if (trimmed.length === last.text.length) break;
    if (trimmed.length === 0) runs.pop();
    else {
      last.text = trimmed;
      break;
    }
  }
}

function flushLine(st: HtmlBuildState, forceEmpty = false): void {
  if (st.preDepth === 0) trimTrailingRunWhitespace(st.runs);
  const text = st.runs.map((r) => r.text).join("");
  if (text.length === 0 && !forceEmpty) return;
  const allBold = st.headingBold || (st.runs.length > 0 && st.runs.every((r) => r.bold));
  st.lines.push({
    text: text || " ",
    size: st.size,
    bold: allBold,
    ...(st.runs.length > 0 ? { runs: st.runs } : {}),
  });
  st.runs = [];
}

function appendPreText(st: HtmlBuildState, decoded: string, isBold: boolean): void {
  let text = decoded;
  if (st.preJustOpened) {
    text = text.replace(/^\r?\n/, "");
    st.preJustOpened = false;
  }
  const parts = text.split(/\r\n|\r|\n/);
  for (let idx = 0; idx < parts.length; idx++) {
    if (idx > 0) flushLine(st, true);
    const part = parts[idx] ?? "";
    if (part) pushTextRun(st.runs, part, isBold);
  }
}

function appendDecodedText(st: HtmlBuildState, rawSlice: string, isBold: boolean): void {
  const decoded = decodeHtmlEntities(rawSlice, HTML_DECODE_OPTS);
  if (!decoded) return;
  if (st.preDepth > 0) {
    appendPreText(st, decoded, isBold);
    return;
  }
  let collapsed = decoded.replace(/\s+/g, " ");
  if (!collapsed) return;
  const lastRunText = st.runs.at(-1)?.text ?? "";
  if (collapsed.startsWith(" ") && (lastRunText.length === 0 || lastRunText.endsWith(" "))) {
    collapsed = collapsed.slice(1);
  }
  if (collapsed) pushTextRun(st.runs, collapsed, isBold);
}

function handleBlockBoundaryTag(tagName: string, isClose: boolean, st: HtmlBuildState): void {
  if (!isClose) {
    flushLine(st);
    return;
  }
  if (tagName === "tr") {
    trimTrailingRunWhitespace(st.runs);
    const last = st.runs.at(-1);
    if (last?.text.endsWith(" |")) last.text = last.text.slice(0, -2);
    flushLine(st);
  } else if (st.runs.length > 0) {
    flushLine(st);
  }
}

function handleHeadingTag(level: number, isClose: boolean, st: HtmlBuildState): void {
  flushLine(st);
  st.size = isClose ? st.baseSize : st.baseSize + headingSizeDelta(level);
  st.headingBold = !isClose;
}

function parseOlStart(rawTag: string): number {
  const match = /\bstart\s*=\s*["']?(\d+)/i.exec(rawTag);
  const parsed = match?.[1] ? Number.parseInt(match[1], 10) : 1;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1;
}

function handleListTag(
  tagName: string,
  isClose: boolean,
  rawTag: string,
  st: HtmlBuildState,
): void {
  flushLine(st);
  if (isClose) {
    st.listStack.pop();
    return;
  }
  if (tagName === "ol") {
    st.listStack.push({ ordered: true, nextIndex: parseOlStart(rawTag) });
  } else {
    st.listStack.push({ ordered: false, nextIndex: 0 });
  }
}

function handleListItemTag(isClose: boolean, st: HtmlBuildState): void {
  flushLine(st);
  if (isClose) return;
  const top = st.listStack.at(-1);
  if (top?.ordered) {
    pushTextRun(st.runs, `${top.nextIndex}. `, false);
    top.nextIndex += 1;
  } else {
    pushTextRun(st.runs, "- ", false);
  }
}

function handleHtmlTag(
  tagName: string,
  isClose: boolean,
  rawTag: string,
  st: HtmlBuildState,
): void {
  if (tagName === "br") {
    flushLine(st, true);
    return;
  }
  if (tagName === "pre") {
    flushLine(st);
    if (isClose) {
      st.preDepth = Math.max(0, st.preDepth - 1);
      st.preJustOpened = false;
    } else {
      st.preDepth += 1;
      st.preJustOpened = true;
    }
    return;
  }
  if (tagName === "b" || tagName === "strong") {
    st.boldDepth = Math.max(0, st.boldDepth + (isClose ? -1 : 1));
    return;
  }
  const headingLevel = HEADING_LEVELS[tagName];
  if (headingLevel) {
    handleHeadingTag(headingLevel, isClose, st);
    return;
  }
  if (tagName === "ol" || tagName === "ul") {
    handleListTag(tagName, isClose, rawTag, st);
    return;
  }
  if (tagName === "li") {
    handleListItemTag(isClose, st);
    return;
  }
  if ((tagName === "td" || tagName === "th") && isClose) {
    trimTrailingRunWhitespace(st.runs);
    pushTextRun(st.runs, " | ", st.boldDepth > 0 || st.headingBold);
    return;
  }
  if (BLOCK_TAGS.has(tagName)) handleBlockBoundaryTag(tagName, isClose, st);
}

function stepHtmlTagAt(
  html: string,
  lt: number,
  st: HtmlBuildState,
  stats?: ConvertScanStats,
): number {
  const isBold = st.boldDepth > 0 || st.headingBold;
  if (!isRealHtmlTagStart(html, lt)) {
    pushTextRun(st.runs, "<", isBold);
    return lt + 1;
  }
  if (html.startsWith("<!--", lt)) {
    const endC = html.indexOf("-->", lt + 4);
    if (endC < 0) return html.length;
    if (stats) stats.steps += 1;
    return endC + 3;
  }
  const gt = findHtmlTagEnd(html, lt, stats);
  if (gt < 0) {
    appendDecodedText(st, html.slice(lt), isBold);
    return html.length;
  }
  const rawTag = html.slice(lt + 1, gt).trim();
  const isClose = rawTag.startsWith("/");
  const isSelfClosing = !isClose && rawTag.endsWith("/");
  const name = (isClose ? rawTag.slice(1) : rawTag).split(/[\s/]/)[0]?.toLowerCase() ?? "";
  if (!isClose && !isSelfClosing && SKIP_CONTENT_TAGS.has(name)) {
    const closeEnd = findClosingTagEnd(html, gt + 1, name, stats);
    return closeEnd >= 0 ? closeEnd : html.length;
  }
  handleHtmlTag(name, isClose, rawTag, st);
  return gt + 1;
}

/**
 * Converts HTML markup directly into structured PDF lines in a single O(n) pass:
 * excludes `<head>`/`<style>`/`<script>`/comments, collapses whitespace outside `<pre>`,
 * breaks on all block tags and `<h1>`–`<h6>`, numbers `<ol>` items, preserves invalid numeric
 * character references literally, and avoids trailing blank pages (#980–#984, #996, #1220, #1490).
 */
export function convertHtmlToFormattedLines(
  html: string,
  baseSize: number,
  stats?: ConvertScanStats,
): FormattedTextLine[] {
  assertConvertInputLimit(html, "HTML");
  const st: HtmlBuildState = {
    lines: [],
    runs: [],
    size: baseSize,
    baseSize,
    boldDepth: 0,
    headingBold: false,
    preDepth: 0,
    preJustOpened: false,
    listStack: [],
  };
  let i = 0;
  while (i < html.length) {
    if (stats) stats.steps += 1;
    const lt = html.indexOf("<", i);
    const isBold = st.boldDepth > 0 || st.headingBold;
    if (lt < 0) {
      appendDecodedText(st, html.slice(i), isBold);
      break;
    }
    if (lt > i) appendDecodedText(st, html.slice(i, lt), isBold);
    i = stepHtmlTagAt(html, lt, st, stats);
  }
  flushLine(st);
  while (st.lines.length > 1 && !(st.lines.at(-1)?.text ?? "").trim()) st.lines.pop();
  return st.lines.length > 0 ? st.lines : [{ text: " ", size: baseSize }];
}
