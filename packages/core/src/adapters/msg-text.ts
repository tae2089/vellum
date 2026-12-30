import { extractHeaderParamLinear } from "./email-headers.js";
import {
  findTagEnd,
  isAsciiWs,
  isHtmlTagStart,
  readTagAttribute,
  startsWithAsciiCaseInsensitive,
} from "./email-html-entities.js";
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

function isMetaTagStart(html: string, start: number): boolean {
  const boundary = html.charCodeAt(start + 5);
  return (
    (isAsciiWs(boundary) || boundary === 47) && startsWithAsciiCaseInsensitive(html, start, "<meta")
  );
}

function readMetaCharset(attrs: string, step: () => void): string | undefined {
  const direct = readTagAttribute(attrs, "charset", step);
  if (direct !== undefined) return direct.trim();
  if (readTagAttribute(attrs, "http-equiv", step)?.trim().toLowerCase() !== "content-type") {
    return undefined;
  }
  const content = readTagAttribute(attrs, "content", step);
  if (!content) return undefined;
  // A meta pragma may start with the charset parameter instead of a media type.
  const charset = extractHeaderParamLinear(`;${content}`, "charset", step);
  return charset?.replace(/^(["'])(.*)\1$/, "$2").trim();
}

/** Prescans bounded HTML bytes for a meta charset or content-type pragma (#4130). */
export function detectMsgHtmlCharset(
  raw: Uint8Array,
  fallback: string,
  onStep?: () => void,
): string {
  const head = asciiDecoder.decode(raw.subarray(0, Math.min(raw.byteLength, 2048)));
  const step = onStep ?? (() => {});
  let pos = 0;
  while (pos < head.length) {
    step();
    const tag = head.indexOf("<", pos);
    if (tag < 0) break;
    pos = tag + 1;
    if (head.startsWith("<!--", tag)) {
      const end = head.indexOf("-->", tag + 2);
      if (end < 0) break;
      pos = end + 3;
      continue;
    }
    if (!isHtmlTagStart(head.charCodeAt(pos))) continue;
    const end = findTagEnd(head, pos, head.length, step);
    if (end >= head.length) break;
    pos = end + 1;
    if (!isMetaTagStart(head, tag)) continue;
    const found = readMetaCharset(head.slice(tag + 5, end), step);
    if (found) return found;
  }
  return fallback;
}
