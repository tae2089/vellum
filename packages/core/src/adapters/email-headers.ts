import { MAX_EMAIL_HEADER_BLOCK_CHARS, MAX_EMAIL_HEADER_LINE_CHARS } from "./email-limits.js";
import {
  decodeHeaderValueWithCharset,
  decodeRfc2047Word,
  extractRfc2231Param,
} from "./email-mime-decode.js";
import { readQuotedString } from "./email-quoted-string.js";

export interface EmailHeaderOptions {
  /** Maximum characters kept per unfolded header line (default `MAX_EMAIL_HEADER_LINE_CHARS`). */
  maxLineChars?: number;
  /** Maximum characters processed per header block (default `MAX_EMAIL_HEADER_BLOCK_CHARS`). */
  maxBlockChars?: number;
  /** Optional deterministic step callback for linearity tests (#1626). */
  onStep?: () => void;
}

export interface ParsedEmailHeaders {
  headers: Map<string, string>;
  truncated: boolean;
  steps: number;
}

/**
 * Trims ASCII whitespace only. Never use `String.trim()` on raw latin1-decoded UTF-8 bytes:
 * `0xA0` is the trailing byte of Hangul `'토'` (#526).
 */
export function trimAsciiWhitespace(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end) {
    const c = raw.charCodeAt(start);
    if (c === 32 || c === 9 || c === 13 || c === 10) start += 1;
    else break;
  }
  while (end > start) {
    const c = raw.charCodeAt(end - 1);
    if (c === 32 || c === 9 || c === 13 || c === 10) end -= 1;
    else break;
  }
  return raw.slice(start, end);
}

function matchBlankLineSepLen(raw: string, pos: number): number {
  const c = raw.charCodeAt(pos);
  if (c === 13 && raw.charCodeAt(pos + 1) === 10) {
    if (raw.charCodeAt(pos + 2) === 13 && raw.charCodeAt(pos + 3) === 10) return 4;
    if (raw.charCodeAt(pos + 2) === 10) return 3;
    return 0;
  }
  if (c === 10) {
    if (raw.charCodeAt(pos + 1) === 10) return 2;
    if (raw.charCodeAt(pos + 1) === 13 && raw.charCodeAt(pos + 2) === 10) return 3;
  }
  return 0;
}

/**
 * Splits raw message or MIME part into `[headerBlock, bodyBlock]` in a single linear pass,
 * picking the earliest blank-line separator (`\r\n\r\n` or `\n\n`) (#1626).
 */
export function splitHeaderAndBody(raw: string): [string, string] {
  if (raw.startsWith("\r\n")) return ["", raw.slice(2)];
  if (raw.startsWith("\n")) return ["", raw.slice(1)];
  for (let i = 0; i < raw.length; i++) {
    const sepLen = matchBlankLineSepLen(raw, i);
    if (sepLen > 0) return [raw.slice(0, i), raw.slice(i + sepLen)];
  }
  return [raw, ""];
}

function skipHws(s: string, pos: number, onStep?: () => void): number {
  let i = pos;
  while (i < s.length && (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9)) {
    onStep?.();
    i += 1;
  }
  return i;
}

function readParamValue(
  s: string,
  pos: number,
  onStep?: () => void,
): { value: string; next: number } {
  let i = skipHws(s, pos, onStep);
  if (s.charCodeAt(i) === 34) {
    const { value, next } = readQuotedString(s, i, onStep);
    i = next;
    while (i < s.length && s.charCodeAt(i) !== 59) {
      onStep?.();
      i += 1;
    }
    return { value, next: i };
  }
  const valStart = i;
  while (i < s.length && s.charCodeAt(i) !== 59) {
    onStep?.();
    i += 1;
  }
  return { value: trimAsciiWhitespace(s.slice(valStart, i)), next: i };
}

/**
 * Parses semicolon-separated header parameters in O(n) time respecting quoted values (#1626).
 * Preserves internal spaces in unquoted values such as `filename=my report.pdf` (#1485).
 */
export function extractHeaderParamLinear(
  headerValue: string,
  paramName: string,
  onStep?: () => void,
): string | undefined {
  const target = paramName.toLowerCase();
  let i = 0;
  while (i < headerValue.length && headerValue.charCodeAt(i) !== 59) {
    onStep?.();
    i += 1;
  }
  while (i < headerValue.length) {
    onStep?.();
    if (headerValue.charCodeAt(i) === 59) i += 1;
    i = skipHws(headerValue, i, onStep);
    const nameStart = i;
    while (
      i < headerValue.length &&
      headerValue.charCodeAt(i) !== 61 &&
      headerValue.charCodeAt(i) !== 59
    ) {
      onStep?.();
      i += 1;
    }
    if (i >= headerValue.length || headerValue.charCodeAt(i) !== 61) continue;
    const name = trimAsciiWhitespace(headerValue.slice(nameStart, i)).toLowerCase();
    const { value, next } = readParamValue(headerValue, i + 1, onStep);
    i = next;
    if (name === target && value.length > 0) return value;
  }
  return undefined;
}

export function extractCharset(contentType: string): string | undefined {
  const val = extractHeaderParamLinear(contentType, "charset");
  if (!val) return undefined;
  let end = 0;
  while (end < val.length) {
    const c = val.charCodeAt(end);
    if (c === 32 || c === 9 || c === 34 || c === 59) break;
    end += 1;
  }
  const clean = val.slice(0, end);
  return clean || undefined;
}

export function extractBoundary(contentType: string): string | undefined {
  return extractHeaderParamLinear(contentType, "boundary") || undefined;
}

function extractNameParam(headerValue: string, paramName: string): string | undefined {
  const extended = extractRfc2231Param(headerValue, paramName);
  if (extended) return extended;
  const plain = extractHeaderParamLinear(headerValue, paramName);
  return plain ? decodeRfc2047Word(plain) : undefined;
}

/** `Content-Disposition` wins regardless of how either name is encoded (#2541). */
export function extractFilename(headers: ReadonlyMap<string, string>): string | undefined {
  return (
    extractNameParam(headers.get("content-disposition") ?? "", "filename") ??
    extractNameParam(headers.get("content-type") ?? "", "name")
  );
}

function appendContinuation(
  current: string,
  rawLine: string,
  maxLine: number,
): { next: string; truncated: boolean } {
  const rest = rawLine.slice(skipHws(rawLine, 0));
  const room = maxLine - current.length;
  if (room <= 0) return { next: current, truncated: true };
  const combined = ` ${rest}`;
  if (combined.length > room) return { next: current + combined.slice(0, room), truncated: true };
  return { next: current + combined, truncated: false };
}

function readHeaderLineSlice(
  headerBlock: string,
  pos: number,
  limit: number,
  step: () => void,
): { rawLine: string; next: number } {
  let i = pos;
  while (i < limit && headerBlock.charCodeAt(i) !== 10 && headerBlock.charCodeAt(i) !== 13) {
    step();
    i += 1;
  }
  const rawLine = headerBlock.slice(pos, i);
  if (i >= limit) return { rawLine, next: i };
  step();
  const isCrlf = headerBlock.charCodeAt(i) === 13 && headerBlock.charCodeAt(i + 1) === 10;
  return { rawLine, next: i + (isCrlf ? 2 : 1) };
}

function unfoldHeaderLines(
  headerBlock: string,
  limit: number,
  maxLine: number,
  step: () => void,
): { lines: string[]; truncated: boolean } {
  const lines: string[] = [];
  let current: string | null = null;
  let truncated = false;
  let i = 0;
  while (i < limit) {
    const { rawLine, next } = readHeaderLineSlice(headerBlock, i, limit, step);
    i = next;
    if (!rawLine) continue;
    const first = rawLine.charCodeAt(0);
    if (current !== null && (first === 32 || first === 9)) {
      const merged = appendContinuation(current, rawLine, maxLine);
      current = merged.next;
      truncated = truncated || merged.truncated;
      continue;
    }
    if (current !== null) lines.push(current);
    truncated = truncated || rawLine.length > maxLine;
    current = rawLine.length > maxLine ? rawLine.slice(0, maxLine) : rawLine;
  }
  if (current !== null) lines.push(current);
  return { lines, truncated };
}

/**
 * Unfolds and parses an email header block strictly linearly with line and block caps (#1626).
 * Applies identically to top-level message headers and MIME part / attachment headers.
 */
export function parseEmailHeaders(
  headerBlock: string,
  options?: EmailHeaderOptions,
): ParsedEmailHeaders {
  const maxLine = options?.maxLineChars ?? MAX_EMAIL_HEADER_LINE_CHARS;
  const maxBlock = options?.maxBlockChars ?? MAX_EMAIL_HEADER_BLOCK_CHARS;
  const limit = Math.min(headerBlock.length, maxBlock);
  let steps = 0;
  const step = () => {
    steps += 1;
    options?.onStep?.();
  };

  const unfolded = unfoldHeaderLines(headerBlock, limit, maxLine, step);
  const rawEntries: Array<[string, string]> = [];
  let ctCharset: string | undefined;
  for (const line of unfolded.lines) {
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = trimAsciiWhitespace(line.slice(0, sep)).toLowerCase();
    const rawVal = trimAsciiWhitespace(line.slice(sep + 1));
    rawEntries.push([key, rawVal]);
    if (key === "content-type") ctCharset = extractCharset(rawVal);
  }

  const headers = new Map<string, string>();
  for (const [key, rawVal] of rawEntries) {
    step();
    headers.set(key, decodeHeaderValueWithCharset(rawVal, ctCharset));
  }
  return { headers, truncated: headerBlock.length > maxBlock || unfolded.truncated, steps };
}
