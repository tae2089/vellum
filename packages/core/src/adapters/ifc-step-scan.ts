/** Linear quote-aware STEP scanning helpers for comments, positional args, and strings (#1661, #1662, #1664). */

/** Advances past a single-quoted STEP string literal (`''`-escaped), starting at the opening `'`. */
export function skipStepQuotedString(text: string, openQuoteIdx: number): number {
  const len = text.length;
  let i = openQuoteIdx + 1;
  while (i < len) {
    if (text.charCodeAt(i) !== 39) {
      i += 1;
      continue;
    }
    if (text.charCodeAt(i + 1) === 39) {
      i += 2;
      continue;
    }
    return i + 1;
  }
  return len;
}

/**
 * Replaces STEP ISO-10303-21 block comments (`/* ... *\/`) with a single space in linear O(n) time,
 * never treating `/*` inside single-quoted string literals (`''`-escaped) as comment openers (#1664).
 */
export function stripStepComments(
  text: string,
  onStep?: () => void,
): { text: string; closed: boolean } {
  if (!text.includes("/*")) return { text, closed: true };
  const len = text.length;
  let out = "";
  let chunkStart = 0;
  let i = 0;
  while (i < len) {
    onStep?.();
    const ch = text.charCodeAt(i);
    if (ch === 39) {
      i = skipStepQuotedString(text, i);
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      out += `${text.slice(chunkStart, i)} `;
      const closeIdx = text.indexOf("*/", i + 2);
      if (closeIdx < 0) return { text: out, closed: false };
      i = closeIdx + 2;
      chunkStart = i;
      continue;
    }
    i += 1;
  }
  if (chunkStart === 0) return { text, closed: true };
  return {
    text: chunkStart < len ? out + text.slice(chunkStart) : out,
    closed: true,
  };
}

/**
 * Extracts a single top-level comma-separated STEP argument by 0-based index,
 * respecting single-quoted strings (`''` escapes) and nested parentheses (#1661, #1662).
 */
export function extractStepArg(
  rawArgs: string,
  targetIndex: number,
  onStep?: () => void,
): string | undefined {
  if (targetIndex < 0) return undefined;
  const len = rawArgs.length;
  let i = 0;
  let depth = 0;
  let argIdx = 0;
  let argStart = 0;

  while (i < len) {
    onStep?.();
    const ch = rawArgs.charCodeAt(i);
    if (ch === 39) {
      i = skipStepQuotedString(rawArgs, i);
      continue;
    }
    if (ch === 40) depth += 1;
    else if (ch === 41 && depth > 0) depth -= 1;
    else if (ch === 44 && depth === 0) {
      if (argIdx === targetIndex) return rawArgs.slice(argStart, i).trim();
      argIdx += 1;
      argStart = i + 1;
    }
    i += 1;
  }
  return argIdx === targetIndex ? rawArgs.slice(argStart).trim() : undefined;
}

/** Unwraps a single-quoted STEP string token (`'...'`), returning `undefined` if not quoted. */
export function unwrapStepQuotedString(token: string): string | undefined {
  if (token.length < 2 || token.charCodeAt(0) !== 39 || token.charCodeAt(token.length - 1) !== 39) {
    return undefined;
  }
  return token.slice(1, -1);
}

function decodeX4Range(
  raw: string,
  hexStart: number,
  hexEnd: number,
  hexVal: (code: number) => number,
): string {
  let decoded = "";
  for (let k = hexStart; k + 7 < hexEnd; k += 8) {
    let cp = 0;
    for (let d = 0; d < 8; d++) cp = cp * 16 + hexVal(raw.charCodeAt(k + d));
    if (cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) decoded += String.fromCodePoint(cp);
  }
  return decoded;
}

/** Decodes an ISO-10303-21 `\X2\<4-hex...>\X0\` UTF-16BE sequence linearly (#1657). */
export function tryDecodeStepX2(
  raw: string,
  start: number,
  hexVal: (code: number) => number,
  tick: () => void,
): { decoded: string; next: number } | null {
  const len = raw.length;
  let pos = start + 4;
  while (pos < len) {
    tick();
    const code = raw.charCodeAt(pos);
    if (code === 92 && raw.startsWith("\\X0\\", pos)) {
      if (pos === start + 4) return null;
      let decoded = "";
      for (let k = start + 4; k + 3 < pos; k += 4) {
        const val =
          (hexVal(raw.charCodeAt(k)) << 12) |
          (hexVal(raw.charCodeAt(k + 1)) << 8) |
          (hexVal(raw.charCodeAt(k + 2)) << 4) |
          hexVal(raw.charCodeAt(k + 3));
        if (val >= 0) decoded += String.fromCharCode(val);
      }
      return { decoded, next: pos + 4 };
    }
    if (hexVal(code) < 0) {
      return { decoded: raw.slice(start, pos), next: pos };
    }
    pos += 1;
  }
  return { decoded: raw.slice(start), next: len };
}

function skipWs(text: string, idx: number): number {
  let i = idx;
  while (i < text.length && text.charCodeAt(i) <= 32) i += 1;
  return i;
}

function readStepHeader(
  text: string,
  hashIdx: number,
): { id: number; type: string; argsStart: number } | "incomplete" | null {
  const len = text.length;
  let i = hashIdx + 1;
  let id = 0;
  while (i < len && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57) {
    id = id * 10 + (text.charCodeAt(i) - 48);
    i += 1;
  }
  if (i === hashIdx + 1) return null;
  i = skipWs(text, i);
  if (text[i] !== "=") return null;
  i = skipWs(text, i + 1);
  const typeStart = i;
  while (i < len && /[A-Za-z0-9_]/.test(text[i] ?? "")) i += 1;
  const type = text.slice(typeStart, i).toUpperCase();
  i = skipWs(text, i);
  if (i === len || (type && text[i] !== "(")) return "incomplete";
  if (!type) return null;
  return { id, type, argsStart: i + 1 };
}

/** Scans top-level `#id = TYPE(...);` STEP statements with entity cap enforcement. */
export function scanStepStatements(
  text: string,
  maxEntities: number,
  findCloseParen: (src: string, openIdx: number) => number,
  collapseNewlines: (src: string) => string,
  onStatement: (id: number, type: string, rawArgs: string) => void,
  onLimitExceeded: () => never,
): boolean {
  let pos = 0;
  let count = 0;
  let complete = true;
  while (pos < text.length) {
    const hashIdx = text.indexOf("#", pos);
    if (hashIdx < 0) break;
    const header = readStepHeader(text, hashIdx);
    if (!header || header === "incomplete") {
      if (header === "incomplete") complete = false;
      pos = hashIdx + 1;
      continue;
    }
    const end = findCloseParen(text, header.argsStart - 1);
    if (end < 0) return false;
    count += 1;
    if (count > maxEntities) onLimitExceeded();
    onStatement(header.id, header.type, collapseNewlines(text.slice(header.argsStart, end - 1)));
    pos = end;
  }
  return complete;
}

/**
 * Decodes an ISO-10303-21 `\X4\<8-hex...>\X0\` UTF-32 sequence linearly (#1663).
 * Stops at the first non-hex character so unclosed runs stay strictly O(n).
 */
export function tryDecodeStepX4(
  raw: string,
  start: number,
  hexVal: (code: number) => number,
  tick: () => void,
): { decoded: string; next: number } {
  const len = raw.length;
  let pos = start + 4;
  while (pos < len) {
    tick();
    const code = raw.charCodeAt(pos);
    if (code === 92 && raw.startsWith("\\X0\\", pos)) {
      const hexLen = pos - (start + 4);
      if (hexLen === 0 || hexLen % 8 !== 0) {
        return { decoded: raw.slice(start, pos + 4), next: pos + 4 };
      }
      return { decoded: decodeX4Range(raw, start + 4, pos, hexVal), next: pos + 4 };
    }
    if (hexVal(code) < 0) return { decoded: raw.slice(start, pos), next: pos };
    pos += 1;
  }
  return { decoded: raw.slice(start), next: len };
}
