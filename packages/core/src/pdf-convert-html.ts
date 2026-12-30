import { isAsciiDigit, isAsciiWs, readTagAttribute } from "./adapters/email-html-entities.js";
import { VellumError } from "./errors.js";
import {
  extractPdfToMarkdown,
  extractPdfToReflowHtml,
  extractPdfToSvg,
} from "./pdf-convert-export.js";
import { scanPdfHtml } from "./pdf-convert-html-scan.js";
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

function pushTextRun(runs: TextRun[], text: string, bold: boolean): void {
  if (!text) return;
  const last = runs.at(-1);
  if (last && Boolean(last.bold) === bold) last.text += text;
  else runs.push(bold ? { text, bold: true } : { text });
}

interface HtmlListEntry {
  ordered: boolean;
  nextIndex: number;
  increment: number;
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
  defaultReversedStart(offset: number): number;
  countStep(): void;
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

function parseListInteger(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  let start = 0;
  while (isAsciiWs(raw.charCodeAt(start))) start += 1;
  const sign = raw[start] === "+" || raw[start] === "-";
  if (!isAsciiDigit(raw.charCodeAt(sign ? start + 1 : start))) return undefined;
  const value = Number.parseInt(raw.slice(start), 10);
  return Number.isFinite(value) ? value : undefined;
}

function collectListItemCounts(html: string, stats?: ConvertScanStats): Map<number, number> {
  const counts = new Map<number, number>();
  const stack: number[] = [];
  scanPdfHtml(
    html,
    {
      tag(name, isClose, _attrs, offset) {
        if (name === "ol" || name === "ul") {
          if (isClose) stack.pop();
          else stack.push(offset);
        } else if (name === "li" && !isClose) {
          const list = stack.at(-1);
          if (list !== undefined) counts.set(list, (counts.get(list) ?? 0) + 1);
        }
      },
    },
    stats,
  );
  return counts;
}

function handleListTag(
  tagName: string,
  isClose: boolean,
  attrs: string,
  offset: number,
  st: HtmlBuildState,
): void {
  flushLine(st);
  if (isClose) {
    st.listStack.pop();
    return;
  }
  const ordered = tagName === "ol";
  const reversed = ordered && readTagAttribute(attrs, "reversed", st.countStep) !== undefined;
  const start = ordered
    ? parseListInteger(readTagAttribute(attrs, "start", st.countStep))
    : undefined;
  st.listStack.push({
    ordered,
    nextIndex: start ?? (reversed ? st.defaultReversedStart(offset) : 1),
    increment: reversed ? -1 : 1,
  });
}

function handleListItemTag(isClose: boolean, attrs: string, st: HtmlBuildState): void {
  flushLine(st);
  if (isClose) return;
  const top = st.listStack.at(-1);
  if (top?.ordered) {
    const ordinal =
      parseListInteger(readTagAttribute(attrs, "value", st.countStep)) ?? top.nextIndex;
    pushTextRun(st.runs, `${ordinal}. `, false);
    top.nextIndex = ordinal + top.increment;
  } else {
    pushTextRun(st.runs, "- ", false);
  }
}

function handleHtmlTag(
  tagName: string,
  isClose: boolean,
  attrs: string,
  offset: number,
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
    handleListTag(tagName, isClose, attrs, offset, st);
    return;
  }
  if (tagName === "li") {
    handleListItemTag(isClose, attrs, st);
    return;
  }
  if ((tagName === "td" || tagName === "th") && isClose) {
    trimTrailingRunWhitespace(st.runs);
    pushTextRun(st.runs, " | ", st.boldDepth > 0 || st.headingBold);
    return;
  }
  if (BLOCK_TAGS.has(tagName)) handleBlockBoundaryTag(tagName, isClose, st);
}

/**
 * Converts HTML markup directly into structured PDF lines in O(n) time:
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
  let listItemCounts: Map<number, number> | undefined;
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
    defaultReversedStart(offset) {
      listItemCounts ??= collectListItemCounts(html, stats);
      return listItemCounts.get(offset) ?? 0;
    },
    countStep() {
      if (stats) stats.steps += 1;
    },
  };
  const isBold = () => st.boldDepth > 0 || st.headingBold;
  scanPdfHtml(
    html,
    {
      text(start, end) {
        appendDecodedText(st, html.slice(start, end), isBold());
      },
      literalLessThan() {
        pushTextRun(st.runs, "<", isBold());
      },
      tag(name, isClose, attrs, offset) {
        handleHtmlTag(name, isClose, attrs, offset, st);
      },
    },
    stats,
  );
  flushLine(st);
  while (st.lines.length > 1 && !(st.lines.at(-1)?.text ?? "").trim()) st.lines.pop();
  return st.lines.length > 0 ? st.lines : [{ text: " ", size: baseSize }];
}
