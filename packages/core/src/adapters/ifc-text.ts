import { tryDecodeStepX2, tryDecodeStepX4 } from "./ifc-step-scan.js";

/** Maximum characters kept for an extracted IFC STEP header value (#1657). */
export const MAX_IFC_HEADER_VALUE_CHARS = 4_096;

/** Maximum characters kept for an extracted IFC property or entity string value (#1657). */
export const MAX_IFC_PROPERTY_VALUE_CHARS = 4_096;

/** Privacy-safe warning emitted when IFC header or property values are truncated (#1657). */
export const IFC_VALUE_TRUNCATED_WARNING =
  "Some IFC property or header values were truncated because they exceeded the length limit.";

/** Privacy-safe warning emitted when unsupported STEP `\P` code-page directives appear (#1663). */
export const IFC_CODE_PAGE_WARNING =
  "Some IFC strings contain unsupported STEP code-page directives (\\P) and may not decode accurately.";

export interface IfcTextScanOptions {
  maxChars?: number;
  onStep?: () => void;
  onUnsupportedCodePage?: () => void;
}

export interface IfcTextResult {
  value: string;
  truncated: boolean;
  steps: number;
}

function hexDigitValue(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function isUpperAsciiIdent(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 95;
}

function isAsciiLetterOrDigit(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95
  );
}

/** Truncates a decoded string to `maxChars` without splitting a UTF-16 surrogate pair. */
export function truncateIfcString(
  value: string,
  maxChars: number,
): { value: string; truncated: boolean } {
  if (maxChars <= 0) return { value: "", truncated: value.length > 0 };
  if (value.length <= maxChars) return { value, truncated: false };
  let end = maxChars;
  const lastCode = value.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff && end > 1) end -= 1;
  return { value: value.slice(0, end), truncated: true };
}

function tryDecodeShortStepEscape(
  raw: string,
  i: number,
  tick: () => void,
  onUnsupportedCodePage?: () => void,
): { decoded: string; next: number } | null {
  if (i + 5 <= raw.length && raw.startsWith("\\X\\", i)) {
    const hi = hexDigitValue(raw.charCodeAt(i + 3));
    const lo = hexDigitValue(raw.charCodeAt(i + 4));
    if (hi >= 0 && lo >= 0) {
      tick();
      return { decoded: String.fromCharCode((hi << 4) | lo), next: i + 5 };
    }
  }
  if (i + 4 <= raw.length && raw.startsWith("\\S\\", i)) {
    const shifted = raw.charCodeAt(i + 3);
    if (shifted >= 0x20 && shifted <= 0x7f) {
      tick();
      return { decoded: String.fromCharCode(shifted + 128), next: i + 4 };
    }
  }
  if (i + 4 <= raw.length && raw.charCodeAt(i + 1) === 80 && raw.charCodeAt(i + 3) === 92) {
    const cp = raw.charCodeAt(i + 2);
    if (cp >= 65 && cp <= 73) {
      tick();
      onUnsupportedCodePage?.();
      return { decoded: raw.slice(i, i + 4), next: i + 4 };
    }
  }
  if (raw.charCodeAt(i + 1) === 92) {
    tick();
    return { decoded: "\\", next: i + 2 };
  }
  return null;
}

function tryDecodeStepEscape(
  raw: string,
  i: number,
  tick: () => void,
  onUnsupportedCodePage?: () => void,
): { decoded: string; next: number } | null {
  const ch = raw.charCodeAt(i);
  if (ch === 39 && raw.charCodeAt(i + 1) === 39) {
    tick();
    return { decoded: "'", next: i + 2 };
  }
  if (ch !== 92) return null;
  if (raw.startsWith("\\X2\\", i)) return tryDecodeStepX2(raw, i, hexDigitValue, tick);
  if (raw.startsWith("\\X4\\", i)) return tryDecodeStepX4(raw, i, hexDigitValue, tick);
  return tryDecodeShortStepEscape(raw, i, tick, onUnsupportedCodePage);
}

/**
 * Decodes IFC STEP strings (`''`, `\X2\...\X0\`, `\X4\...\X0\`, `\X\HH`, `\S\c`, `\\`)
 * in a single linear O(n) pass (#1657, #1663).
 */
export function decodeStepStringLinear(
  raw: string,
  onStep?: () => void,
  onUnsupportedCodePage?: () => void,
): string {
  const len = raw.length;
  let out = "";
  let chunkStart = 0;
  let i = 0;
  const tick = () => {
    onStep?.();
  };
  while (i < len) {
    const esc = tryDecodeStepEscape(raw, i, tick, onUnsupportedCodePage);
    if (esc) {
      if (i > chunkStart) out += raw.slice(chunkStart, i);
      out += esc.decoded;
      i = esc.next;
      chunkStart = i;
      continue;
    }
    tick();
    i += 1;
  }
  if (chunkStart === 0) return raw;
  return chunkStart < len ? out + raw.slice(chunkStart) : out;
}

/** Finds the matching `)` for an opening `(` while respecting STEP single-quoted strings. */
export function findMatchingParenQuoteAware(
  text: string,
  openIdx: number,
  onStep?: () => void,
): number {
  let j = openIdx + 1;
  let depth = 1;
  let inQuote = false;
  while (j < text.length && depth > 0) {
    onStep?.();
    const ch = text.charCodeAt(j);
    if (inQuote) {
      if (ch === 39 && text.charCodeAt(j + 1) === 39) j += 1;
      else if (ch === 39) inQuote = false;
    } else if (ch === 39) inQuote = true;
    else if (ch === 40) depth += 1;
    else if (ch === 41) depth -= 1;
    j += 1;
  }
  return depth === 0 ? j : -1;
}

/** Extracts single-quoted STEP string literals from `rawArgs` in linear time. */
export function extractStepStringsLinear(
  rawArgs: string,
  onStep?: () => void,
  onUnsupportedCodePage?: () => void,
): string[] {
  const strings: string[] = [];
  let i = 0;
  const len = rawArgs.length;
  while (i < len) {
    onStep?.();
    if (rawArgs.charCodeAt(i) !== 39) {
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < len) {
      onStep?.();
      if (rawArgs.charCodeAt(j) === 39) {
        if (rawArgs.charCodeAt(j + 1) === 39) {
          j += 2;
          continue;
        }
        break;
      }
      j += 1;
    }
    strings.push(decodeStepStringLinear(rawArgs.slice(i + 1, j), onStep, onUnsupportedCodePage));
    i = j + 1;
  }
  return strings;
}

function matchIfcTypeParenAt(
  rawArgs: string,
  start: number,
  onStep?: () => void,
): { openIdx: number; next: number } {
  let j = start + 3;
  while (j < rawArgs.length && isUpperAsciiIdent(rawArgs.charCodeAt(j))) {
    onStep?.();
    j += 1;
  }
  if (j === start + 3) return { openIdx: -1, next: j };
  while (j < rawArgs.length && rawArgs.charCodeAt(j) <= 32) {
    onStep?.();
    j += 1;
  }
  return rawArgs.charCodeAt(j) === 40 ? { openIdx: j, next: j } : { openIdx: -1, next: j };
}

function findIfcTypeOpenParen(rawArgs: string, onStep?: () => void): number {
  let i = 0;
  while (i < rawArgs.length) {
    onStep?.();
    if (rawArgs.startsWith("IFC", i)) {
      const res = matchIfcTypeParenAt(rawArgs, i, onStep);
      if (res.openIdx >= 0) return res.openIdx;
      i = res.next;
      continue;
    }
    i += 1;
  }
  return -1;
}

/**
 * Extracts and caps an `IFCPROPERTYSINGLEVALUE` nominal value in linear O(n) time (#1657).
 */
export function extractPropertySingleValueWithStats(
  rawArgs: string,
  options?: IfcTextScanOptions,
): IfcTextResult {
  const maxChars = options?.maxChars ?? MAX_IFC_PROPERTY_VALUE_CHARS;
  let steps = 0;
  const tick = () => {
    steps += 1;
    options?.onStep?.();
  };
  const openIdx = findIfcTypeOpenParen(rawArgs, tick);
  if (openIdx < 0) return { value: "", truncated: false, steps };
  const endIdx = findMatchingParenQuoteAware(rawArgs, openIdx, tick);
  if (endIdx < 0) return { value: "", truncated: false, steps };
  const inner = rawArgs.slice(openIdx + 1, endIdx - 1).trim();
  const unwrapped =
    inner.length >= 2 && inner.startsWith("'") && inner.endsWith("'") ? inner.slice(1, -1) : inner;
  const decoded = decodeStepStringLinear(unwrapped, tick, options?.onUnsupportedCodePage);
  const capped = truncateIfcString(decoded, maxChars);
  return { value: capped.value, truncated: capped.truncated, steps };
}

function matchesAsciiInsensitive(text: string, pos: number, upperKey: string): boolean {
  if (pos + upperKey.length > text.length) return false;
  for (let k = 0; k < upperKey.length; k++) {
    let code = text.charCodeAt(pos + k);
    if (code >= 97 && code <= 122) code -= 32;
    if (code !== upperKey.charCodeAt(k)) return false;
  }
  return true;
}

function skipWsLinear(text: string, start: number, tick: () => void): number {
  let i = start;
  while (i < text.length && text.charCodeAt(i) <= 32) {
    tick();
    i += 1;
  }
  return i;
}

function isFollowedBySemicolon(text: string, afterIdx: number): boolean {
  let look = afterIdx;
  while (look < text.length && text.charCodeAt(look) <= 32) look += 1;
  return text.charCodeAt(look) === 59;
}

function readHeaderClauseSpan(
  text: string,
  openIdx: number,
  tick: () => void,
): { start: number; end: number } | null {
  let k = openIdx + 1;
  let inQuote = false;
  while (k < text.length) {
    tick();
    const ch = text.charCodeAt(k);
    if (inQuote) {
      if (ch === 39 && text.charCodeAt(k + 1) === 39) k += 1;
      else if (ch === 39) inQuote = false;
    } else if (ch === 39) inQuote = true;
    else if (ch === 59) return null;
    else if (ch === 41 && isFollowedBySemicolon(text, k + 1)) {
      return { start: openIdx + 1, end: k };
    }
    k += 1;
  }
  return null;
}

function findHeaderRawSpan(
  text: string,
  upperKey: string,
  tick: () => void,
): { start: number; end: number } | null {
  let i = 0;
  while (i < text.length) {
    tick();
    if (!matchesAsciiInsensitive(text, i, upperKey)) {
      i += 1;
      continue;
    }
    const prevOk = i === 0 || !isAsciiLetterOrDigit(text.charCodeAt(i - 1));
    const j = skipWsLinear(text, i + upperKey.length, tick);
    if (prevOk && text.charCodeAt(j) === 40) return readHeaderClauseSpan(text, j, tick);
    i = j;
  }
  return null;
}

/**
 * Extracts and caps an IFC STEP header value (`FILE_SCHEMA`, `FILE_DESCRIPTION`, `FILE_NAME`)
 * in linear O(n) time without dynamic `RegExp` (#1657).
 */
export function extractIfcHeaderValueWithStats(
  text: string,
  key: string,
  options?: IfcTextScanOptions,
): IfcTextResult {
  const maxChars = options?.maxChars ?? MAX_IFC_HEADER_VALUE_CHARS;
  let steps = 0;
  const tick = () => {
    steps += 1;
    options?.onStep?.();
  };
  const span = findHeaderRawSpan(text, key.toUpperCase(), tick);
  if (!span) return { value: "", truncated: false, steps };
  const raw = text.slice(span.start, span.end);
  const firstStr = extractStepStringsLinear(raw, tick)[0];
  const candidate = firstStr ?? raw.trim();
  const capped = truncateIfcString(candidate, maxChars);
  return { value: capped.value, truncated: capped.truncated, steps };
}

/** Replaces `\r\n` and `\n` with spaces in a single linear pass. */
export function collapseStepNewlines(text: string): string {
  if (!text.includes("\n")) return text;
  let out = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13 && text.charCodeAt(i + 1) === 10) {
      out += `${text.slice(start, i)} `;
      i += 1;
      start = i + 1;
    } else if (ch === 10) {
      out += `${text.slice(start, i)} `;
      start = i + 1;
    }
  }
  return start < text.length ? out + text.slice(start) : out;
}
