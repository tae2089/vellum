import {
  decodeHtmlEntities,
  HtmlTextBuilder,
  isAsciiLetter,
  isAsciiWs,
  parseTagNameAndAttrs,
  readTagAttribute,
  sanitizeSafeHref,
  startsWithAsciiCaseInsensitive,
} from "./email-html-entities.js";
import { MAX_EMAIL_BODY_CHARS, MAX_EMAIL_HTML_INPUT_CHARS } from "./email-limits.js";

export { decodeHtmlEntities, sanitizeSafeHref };

const MAX_STACK_DEPTH = 16;

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "figure",
  "figcaption",
  "hr",
  "address",
]);

const INLINE_TAGS = new Set([
  "abbr",
  "b",
  "bdi",
  "bdo",
  "big",
  "cite",
  "code",
  "del",
  "dfn",
  "em",
  "font",
  "i",
  "ins",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "time",
  "tt",
  "u",
  "var",
]);

const SKIP_CONTENT_TAGS = new Set(["head", "style", "script"]);

export interface EmailHtmlOptions {
  /** Maximum input HTML characters inspected (default `MAX_EMAIL_HTML_INPUT_CHARS`). */
  maxInputChars?: number;
  /** Maximum output plain-text characters emitted (default `MAX_EMAIL_BODY_CHARS`). */
  maxOutputChars?: number;
  /** Optional deterministic step callback for linearity verification tests. */
  onStep?: () => void;
}

export interface SanitizedEmailHtml {
  text: string;
  truncated: boolean;
  steps: number;
}

interface LinkEntry {
  safeUrl: string | null;
  labelStart: number;
}

interface ListEntry {
  kind: "ul" | "ol";
  index: number;
}

interface HtmlState {
  inPre: boolean;
  skipTag: string | null;
  links: LinkEntry[];
  lists: ListEntry[];
  tableRowHasCell: boolean[];
}

function flushLink(builder: HtmlTextBuilder, entry: LinkEntry): void {
  if (!entry.safeUrl) return;
  const label = builder.sliceFrom(entry.labelStart).trim();
  if (!label) {
    builder.emitText(entry.safeUrl, false);
    return;
  }
  const lowerLabel = label.toLowerCase();
  const lowerUrl = entry.safeUrl.toLowerCase();
  const bareMail = lowerUrl.startsWith("mailto:") ? lowerUrl.slice(7) : "";
  if (lowerLabel === lowerUrl || (bareMail && lowerLabel === bareMail)) return;
  builder.emitText(` (${entry.safeUrl})`, false);
}

function openList(name: "ul" | "ol", attrs: string, lists: ListEntry[], step: () => void): void {
  if (lists.length >= MAX_STACK_DEPTH) return;
  const startRaw = name === "ol" ? readTagAttribute(attrs, "start", step) : undefined;
  const startNum = startRaw ? Number.parseInt(startRaw, 10) : 1;
  lists.push({ kind: name, index: Number.isFinite(startNum) ? startNum - 1 : 0 });
}

function closeList(name: "ul" | "ol", lists: ListEntry[]): void {
  for (let k = lists.length - 1; k >= 0; k--) {
    if (lists[k]?.kind === name) {
      lists.splice(k, 1);
      break;
    }
  }
}

function handleListTag(
  name: "ul" | "ol" | "li",
  isClose: boolean,
  attrs: string,
  builder: HtmlTextBuilder,
  lists: ListEntry[],
  step: () => void,
): void {
  builder.emitNewline(false);
  if (name === "li") {
    if (isClose) return;
    const top = lists[lists.length - 1];
    if (top?.kind === "ol") {
      top.index += 1;
      builder.emitLiteral(`${top.index}. `, true);
    } else {
      builder.emitLiteral("• ", true);
    }
    return;
  }
  if (isClose) closeList(name, lists);
  else openList(name, attrs, lists, step);
}

function handleTableTag(
  name: string,
  isClose: boolean,
  builder: HtmlTextBuilder,
  tableRowHasCell: boolean[],
): void {
  if (name === "td" || name === "th") {
    if (isClose) return;
    const topIdx = tableRowHasCell.length - 1;
    if (topIdx >= 0 && tableRowHasCell[topIdx]) {
      builder.emitLiteral(" | ", true);
    } else if (topIdx >= 0) {
      tableRowHasCell[topIdx] = true;
    }
    return;
  }
  builder.emitNewline(false);
  if (name === "table") {
    if (!isClose && tableRowHasCell.length < MAX_STACK_DEPTH) tableRowHasCell.push(false);
    else if (isClose && tableRowHasCell.length > 0) tableRowHasCell.pop();
  } else if (name === "tr" && !isClose && tableRowHasCell.length > 0) {
    tableRowHasCell[tableRowHasCell.length - 1] = false;
  }
}

const TABLE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th"]);

function handleAnchorTag(
  isClose: boolean,
  attrs: string,
  builder: HtmlTextBuilder,
  links: LinkEntry[],
  step: () => void,
): void {
  if (isClose) {
    const entry = links.pop();
    if (entry) flushLink(builder, entry);
    return;
  }
  if (links.length >= MAX_STACK_DEPTH) return;
  const href = readTagAttribute(attrs, "href", step);
  const decoded = href ? decodeHtmlEntities(href, step) : "";
  links.push({
    safeUrl: decoded ? sanitizeSafeHref(decoded) : null,
    labelStart: builder.length,
  });
}

function handleTag(
  name: string,
  isClose: boolean,
  attrs: string,
  builder: HtmlTextBuilder,
  st: HtmlState,
  step: () => void,
): void {
  if (!isClose && SKIP_CONTENT_TAGS.has(name)) {
    st.skipTag = name;
    return;
  }
  if (name === "br") {
    builder.emitNewline(true);
    return;
  }
  if (name === "pre") {
    builder.emitNewline(false);
    st.inPre = !isClose;
    return;
  }
  if (name === "a") {
    handleAnchorTag(isClose, attrs, builder, st.links, step);
    return;
  }
  if (name === "ul" || name === "ol" || name === "li") {
    handleListTag(name, isClose, attrs, builder, st.lists, step);
    return;
  }
  if (TABLE_TAGS.has(name)) {
    handleTableTag(name, isClose, builder, st.tableRowHasCell);
    return;
  }
  if (BLOCK_TAGS.has(name)) builder.emitNewline(false);
  else if (!INLINE_TAGS.has(name)) builder.emitSpace();
}

function consumeSkipTag(
  html: string,
  i: number,
  limit: number,
  skipTag: string,
  step: () => void,
): { next: number; closed: boolean } {
  const closePrefix = `</${skipTag}`;
  if (html.charCodeAt(i) === 60 && startsWithAsciiCaseInsensitive(html, i, closePrefix)) {
    const after = html.charCodeAt(i + closePrefix.length);
    if (after === 62 || isAsciiWs(after) || Number.isNaN(after)) {
      let j = i + closePrefix.length;
      while (j < limit && html.charCodeAt(j) !== 62) {
        step();
        j += 1;
      }
      return { next: j < limit ? j + 1 : limit, closed: true };
    }
  }
  return { next: i + 1, closed: false };
}

function consumeTag(
  html: string,
  i: number,
  limit: number,
  builder: HtmlTextBuilder,
  st: HtmlState,
  step: () => void,
): number {
  const next = html.charCodeAt(i + 1);
  if (!(next === 47 || next === 33 || next === 63 || isAsciiLetter(next))) {
    builder.emitText("<", st.inPre);
    return i + 1;
  }
  let j = i + 1;
  let quote = 0;
  while (j < limit) {
    step();
    const tc = html.charCodeAt(j);
    if (quote !== 0) {
      if (tc === quote) quote = 0;
    } else if (tc === 34 || tc === 39) {
      quote = tc;
    } else if (tc === 62) {
      break;
    }
    j += 1;
  }
  if (j >= limit) return limit;
  const { isClose, name, attrs } = parseTagNameAndAttrs(html.slice(i + 1, j));
  handleTag(name, isClose, attrs, builder, st, step);
  return j + 1;
}

function consumeTextRun(
  html: string,
  start: number,
  limit: number,
  builder: HtmlTextBuilder,
  inPre: boolean,
  step: () => void,
): number {
  let i = start;
  while (i < limit && html.charCodeAt(i) !== 60) {
    step();
    i += 1;
  }
  const rawText = html.slice(start, i);
  const normalized = inPre ? rawText.replace(/\r\n/g, "\n") : rawText;
  builder.emitText(decodeHtmlEntities(normalized, step), inPre);
  return i;
}

function advanceHtmlStep(
  html: string,
  i: number,
  limit: number,
  builder: HtmlTextBuilder,
  st: HtmlState & { inComment: boolean },
  step: () => void,
): number {
  if (st.inComment) {
    const closed = html.charCodeAt(i) === 45 && html.startsWith("-->", i);
    st.inComment = !closed;
    return i + (closed ? 3 : 1);
  }
  if (st.skipTag !== null) {
    const res = consumeSkipTag(html, i, limit, st.skipTag, step);
    if (res.closed) st.skipTag = null;
    return res.next;
  }
  if (html.charCodeAt(i) !== 60) {
    return consumeTextRun(html, i, limit, builder, st.inPre, step);
  }
  if (html.startsWith("<!--", i)) {
    st.inComment = true;
    return i + 4;
  }
  return consumeTag(html, i, limit, builder, st, step);
}

/**
 * Strictly linear O(n) HTML email body sanitizer (#1290, #1615, #928, #1477).
 * Shared identically by EML and MSG parsers.
 */
export function sanitizeEmailHtml(html: string, options?: EmailHtmlOptions): SanitizedEmailHtml {
  const maxInput = options?.maxInputChars ?? MAX_EMAIL_HTML_INPUT_CHARS;
  const limit = Math.min(html.length, maxInput);
  const builder = new HtmlTextBuilder(options?.maxOutputChars ?? MAX_EMAIL_BODY_CHARS);
  let steps = 0;
  const step = () => {
    steps += 1;
    options?.onStep?.();
  };
  const st: HtmlState & { inComment: boolean } = {
    inPre: false,
    skipTag: null,
    links: [],
    lists: [],
    tableRowHasCell: [],
    inComment: false,
  };
  let i = 0;
  while (i < limit && !builder.truncated) {
    step();
    i = advanceHtmlStep(html, i, limit, builder, st, step);
  }
  while (st.links.length > 0 && !builder.truncated) {
    const entry = st.links.pop();
    if (entry) flushLink(builder, entry);
  }
  return { text: builder.finish(), truncated: html.length > maxInput || builder.truncated, steps };
}

/**
 * Converts HTML email body into readable plain text, preserving safe link URLs,
 * list markers, table cell separators, `<pre>` whitespace, and entities (#928, #1290, #1477, #1615).
 */
export function stripHtmlToText(html: string, options?: EmailHtmlOptions): string {
  return sanitizeEmailHtml(html, options).text;
}
