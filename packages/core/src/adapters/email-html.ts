import { HtmlTextBuilder } from "./email-html-builder.js";
import {
  decodeHtmlEntities,
  isAsciiLetter,
  isAsciiWs,
  parseTagNameAndAttrs,
  sanitizeSafeHref,
  startsWithAsciiCaseInsensitive,
} from "./email-html-entities.js";
import { flushLink, type HtmlState, handleTag } from "./email-html-tags.js";
import { MAX_EMAIL_BODY_CHARS, MAX_EMAIL_HTML_INPUT_CHARS } from "./email-limits.js";

export { decodeHtmlEntities, sanitizeSafeHref };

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
