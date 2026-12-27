import { MAX_MSG_PROPERTY_CHARS } from "./email-limits.js";

export interface MsgTextCleanResult {
  text: string;
  truncated: boolean;
  steps: number;
}

const asciiDecoder = new TextDecoder("iso-8859-1", { fatal: false });

function isJsTrimWhitespace(code: number): boolean {
  if (code === 32 || (code >= 9 && code <= 13)) return true;
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/**
 * Strips trailing NUL bytes, trims leading/trailing whitespace, and enforces `maxChars`
 * in strict O(n) linear time without `/\0+$/` regex backtracking (#1657).
 */
export function cleanMsgTextWithStats(
  raw: string,
  maxChars = MAX_MSG_PROPERTY_CHARS,
  onStep?: () => void,
): MsgTextCleanResult {
  let steps = 0;
  let end = raw.length;
  while (end > 0 && raw.charCodeAt(end - 1) === 0) {
    steps += 1;
    onStep?.();
    end -= 1;
  }
  while (end > 0 && isJsTrimWhitespace(raw.charCodeAt(end - 1))) {
    steps += 1;
    onStep?.();
    end -= 1;
  }
  let start = 0;
  while (start < end && isJsTrimWhitespace(raw.charCodeAt(start))) {
    steps += 1;
    onStep?.();
    start += 1;
  }
  const truncated = end - start > maxChars;
  if (truncated) end = start + Math.max(0, maxChars);
  return { text: raw.slice(start, end), truncated, steps };
}

function isCharsetTokenChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 46 || // '.'
    code === 95 || // '_'
    code === 45 // '-'
  );
}

function extractCharsetFromMetaTag(tagLower: string, tagRaw: string): string | null {
  const csIdx = tagLower.indexOf("charset=");
  if (csIdx < 0) return null;
  let pos = csIdx + 8;
  while (pos < tagRaw.length) {
    const c = tagRaw.charCodeAt(pos);
    if (c === 34 || c === 39 || c <= 32) pos += 1;
    else break;
  }
  const start = pos;
  while (pos < tagRaw.length && isCharsetTokenChar(tagRaw.charCodeAt(pos))) pos += 1;
  return pos > start ? tagRaw.slice(start, pos).trim() : null;
}

/** Detects `<meta charset=...>` in strict linear time without regex backtracking (#1657). */
export function detectMsgHtmlCharset(
  raw: Uint8Array,
  fallback: string,
  onStep?: () => void,
): string {
  const head = asciiDecoder.decode(raw.subarray(0, Math.min(raw.byteLength, 2048)));
  const lower = head.toLowerCase();
  let pos = 0;
  while (pos < lower.length) {
    onStep?.();
    const metaIdx = lower.indexOf("<meta", pos);
    if (metaIdx < 0) break;
    const gtIdx = lower.indexOf(">", metaIdx + 5);
    if (gtIdx < 0) break;
    const found = extractCharsetFromMetaTag(
      lower.slice(metaIdx + 5, gtIdx),
      head.slice(metaIdx + 5, gtIdx),
    );
    if (found) return found;
    pos = gtIdx + 1;
  }
  return fallback;
}
