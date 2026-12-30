import {
  extractStepArg,
  skipStepQuotedString,
  tryDecodeStepX2,
  tryDecodeStepX4,
  unwrapStepQuotedString,
} from "./ifc-step-scan.js";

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

function findIfcTypeOpenParen(nominalValue: string, onStep: () => void): number {
  if (!nominalValue.startsWith("IFC")) return -1;
  let i = 3;
  while (i < nominalValue.length && isUpperAsciiIdent(nominalValue.charCodeAt(i))) {
    onStep();
    i += 1;
  }
  if (i === 3) return -1;
  i = skipWsLinear(nominalValue, i, onStep);
  return nominalValue.charCodeAt(i) === 40 ? i : -1;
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
  const nominalValue = extractStepArg(rawArgs, 2, tick);
  if (!nominalValue) return { value: "", truncated: false, steps };
  const openIdx = findIfcTypeOpenParen(nominalValue, tick);
  if (openIdx < 0) return { value: "", truncated: false, steps };
  const endIdx = findMatchingParenQuoteAware(nominalValue, openIdx, tick);
  if (endIdx !== nominalValue.length) return { value: "", truncated: false, steps };
  const inner = nominalValue.slice(openIdx + 1, endIdx - 1).trim();
  const decoded = decodeStepStringLinear(
    unwrapStepQuotedString(inner) ?? inner,
    tick,
    options?.onUnsupportedCodePage,
  );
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

function findHeaderStatementEnd(text: string, start: number, tick: () => void): number {
  let i = start;
  while (i < text.length) {
    tick();
    const ch = text.charCodeAt(i);
    if (ch === 59) return i;
    if (ch === 39) {
      i = skipStepQuotedString(text, i);
    } else if (ch === 40) {
      i = findMatchingParenQuoteAware(text, i, tick);
      if (i < 0) return -1;
    } else {
      i += 1;
    }
  }
  return -1;
}

function afterHeaderKeyword(text: string, start: number, key: string, tick: () => void): number {
  return matchesAsciiInsensitive(text, start, key)
    ? skipWsLinear(text, start + key.length, tick)
    : -1;
}

function endsHeaderSection(text: string, start: number, end: number, tick: () => void): boolean {
  if (afterHeaderKeyword(text, start, "ENDSEC", tick) === end) return true;
  const data = afterHeaderKeyword(text, start, "DATA", tick);
  return data === end || text.charCodeAt(data) === 40;
}

function readHeaderDeclaration(
  text: string,
  start: number,
  end: number,
  key: string,
  tick: () => void,
): { start: number; end: number } | null {
  const open = afterHeaderKeyword(text, start, key, tick);
  if (text.charCodeAt(open) !== 40) return null;
  const close = findMatchingParenQuoteAware(text, open, tick);
  return close > 0 && skipWsLinear(text, close, tick) === end
    ? { start: open + 1, end: close - 1 }
    : null;
}

function findHeaderRawSpan(
  text: string,
  upperKey: string,
  tick: () => void,
): { start: number; end: number } | null {
  let start = skipWsLinear(text, 0, tick);
  let explicitHeader = false;
  let fragment: { start: number; end: number } | null = null;
  while (start < text.length && text.charCodeAt(start) !== 35) {
    const end = findHeaderStatementEnd(text, start, tick);
    if (end < 0 || endsHeaderSection(text, start, end, tick)) break;
    if (afterHeaderKeyword(text, start, "HEADER", tick) === end) {
      explicitHeader = true;
      fragment = null;
    } else {
      const span = readHeaderDeclaration(text, start, end, upperKey, tick);
      if (span && explicitHeader) return span;
      fragment ??= span;
    }
    start = skipWsLinear(text, end + 1, tick);
  }
  return fragment;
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
  const firstStr = extractStepStringsLinear(raw, tick, options?.onUnsupportedCodePage)[0];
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
