function isPdfDelimiterOrSpace(ch: string | undefined): boolean {
  return ch === undefined || /[\s/<>[\]()%]/.test(ch);
}

function skipPdfComment(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i += 1;
  return i;
}

function skipSpaceAndComments(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "%") {
      i = skipPdfComment(text, i);
      continue;
    }
    if (ch !== undefined && /\s/.test(ch)) {
      i += 1;
      continue;
    }
    break;
  }
  return i;
}

function skipPdfHexString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== ">") i += 1;
  return i < text.length ? i + 1 : i;
}

function skipPdfName(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && !isPdfDelimiterOrSpace(text[i])) i += 1;
  return i;
}

function decodePdfNameKey(rawName: string): string {
  if (!rawName.includes("#")) return rawName;
  return rawName.replace(/#([0-9A-Fa-f]{2})/g, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function skipBalancedParens(text: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return i;
}

function stepBalancedToken(
  text: string,
  i: number,
  state: { dictDepth: number; arrDepth: number },
): number {
  const ch = text[i];
  if (ch === "%") return skipPdfComment(text, i);
  if (ch === "(") return skipBalancedParens(text, i);
  if (ch === "<" && text[i + 1] === "<") {
    state.dictDepth += 1;
    return i + 2;
  }
  if (ch === ">" && text[i + 1] === ">") {
    state.dictDepth -= 1;
    return i + 2;
  }
  if (ch === "<") return skipPdfHexString(text, i);
  if (ch === "[") state.arrDepth += 1;
  else if (ch === "]") state.arrDepth -= 1;
  return i + 1;
}

function skipBalancedDictOrArray(text: string, start: number): number {
  const state = { dictDepth: 0, arrDepth: 0 };
  let i = start;
  while (i < text.length) {
    i = stepBalancedToken(text, i, state);
    if (state.dictDepth === 0 && state.arrDepth === 0) return i;
  }
  return i;
}

export function skipPdfValue(text: string, start: number): number {
  let i = skipSpaceAndComments(text, start);
  if (i >= text.length) return i;
  const ch = text[i];
  if (ch === "(") return skipBalancedParens(text, i);
  if (ch === "[" || (ch === "<" && text[i + 1] === "<")) {
    return skipBalancedDictOrArray(text, i);
  }
  if (ch === "<") return skipPdfHexString(text, i);
  const refMatch = /^\d+\s+\d+\s+R(?=$|[\s/<>[\]()%])/.exec(text.slice(i));
  if (refMatch) return i + refMatch[0].length;
  if (ch === "/") return skipPdfName(text, i);
  while (i < text.length && !isPdfDelimiterOrSpace(text[i])) i += 1;
  return i;
}

export interface PdfDictEntrySpan {
  key: string;
  decodedKey: string;
  keyStart: number;
  keyEnd: number;
  valueStart: number;
  valueEnd: number;
}

function advanceNonKeyToken(text: string, pos: number): number {
  const ch = text[pos];
  if (ch === "(") return skipBalancedParens(text, pos);
  if (ch === "<" && text[pos + 1] === "<") return skipBalancedDictOrArray(text, pos);
  if (ch === "<") return skipPdfHexString(text, pos);
  if (ch === "[") return skipBalancedDictOrArray(text, pos);
  return pos + 1;
}

/**
 * Scans top-level key/value spans of a PDF dictionary (or bare dictionary body fragment).
 * Works with compact PDFium notation (`0/Thumb 4 0 R`, `/Type/Page/PieceInfo<</A 1>>`)
 * while ignoring matching text inside literal strings, hex strings, comments, and values (#1164).
 */
export function scanPdfDictEntries(dictText: string): PdfDictEntrySpan[] {
  const entries: PdfDictEntrySpan[] = [];
  let i = skipSpaceAndComments(dictText, 0);
  const hasOuterDict = dictText[i] === "<" && dictText[i + 1] === "<";
  if (hasOuterDict) i += 2;
  while (i < dictText.length) {
    i = skipSpaceAndComments(dictText, i);
    if (i >= dictText.length) break;
    if (hasOuterDict && dictText[i] === ">" && dictText[i + 1] === ">") break;
    if (dictText[i] !== "/") {
      i = advanceNonKeyToken(dictText, i);
      continue;
    }
    const keyStart = i;
    const keyEnd = skipPdfName(dictText, keyStart);
    const key = dictText.slice(keyStart, keyEnd);
    const valueStart = skipSpaceAndComments(dictText, keyEnd);
    const valueEnd = skipPdfValue(dictText, valueStart);
    entries.push({
      key,
      decodedKey: decodePdfNameKey(key),
      keyStart,
      keyEnd,
      valueStart,
      valueEnd,
    });
    i = Math.max(valueEnd, keyEnd);
  }
  return entries;
}

function hasDictKeyRecursive(dictText: string, target: string): boolean {
  for (const entry of scanPdfDictEntries(dictText)) {
    if (entry.decodedKey === target) return true;
    const val = dictText.slice(entry.valueStart, entry.valueEnd);
    if (val.startsWith("<<") && val.endsWith(">>") && hasDictKeyRecursive(val, target)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if `key` appears as a dictionary key entry at top level or inside nested
 * `<< ... >>` dictionaries (ignoring string literals, hex strings, comments, and value
 * positions, and handling `#XX` name escapes) (#1164).
 */
export function hasPdfDictKeyEntry(dictText: string, key: string): boolean {
  return hasDictKeyRecursive(dictText, decodePdfNameKey(key));
}

function stripDictKeyRecursive(
  dictText: string,
  target: string,
): { text: string; removed: number } {
  const entries = scanPdfDictEntries(dictText);
  if (entries.length === 0) return { text: dictText, removed: 0 };
  let out = "";
  let cursor = 0;
  let removed = 0;
  for (const e of entries) {
    if (e.decodedKey === target) {
      out += dictText.slice(cursor, e.keyStart);
      cursor = e.valueEnd;
      removed += 1;
      continue;
    }
    const val = dictText.slice(e.valueStart, e.valueEnd);
    if (val.startsWith("<<") && val.endsWith(">>")) {
      const inner = stripDictKeyRecursive(val, target);
      if (inner.removed > 0) {
        out += dictText.slice(cursor, e.valueStart) + inner.text;
        cursor = e.valueEnd;
        removed += inner.removed;
      }
    }
  }
  if (removed === 0) return { text: dictText, removed: 0 };
  out += dictText.slice(cursor);
  return { text: out, removed };
}

/**
 * Removes every occurrence of `key` and its full balanced PDF value (including nested
 * `<< ... >>`, `[ ... ]`, escaped `(...)`, `<...>`, `N G R`, or `/Name`), regardless of
 * preceding whitespace/character (e.g. PDFium's compact `0/Thumb 4 0 R`) (#418, #1164).
 */
export function stripBalancedPdfDictEntry(
  dictText: string,
  key: string,
): { text: string; removed: number } {
  return stripDictKeyRecursive(dictText, decodePdfNameKey(key));
}

/**
 * Finds the balanced `<< ... >>` dictionary value for `key` (ignoring nested dicts/strings/values) (#473, #1164).
 */
export function findBalancedDictRange(
  text: string,
  key: string,
): { start: number; end: number; dictStart: number; dictEnd: number } | null {
  const target = decodePdfNameKey(key);
  for (const entry of scanPdfDictEntries(text)) {
    if (entry.decodedKey !== target) continue;
    if (text[entry.valueStart] === "<" && text[entry.valueStart + 1] === "<") {
      return {
        start: entry.keyStart,
        end: entry.valueEnd,
        dictStart: entry.valueStart,
        dictEnd: entry.valueEnd,
      };
    }
  }
  return null;
}

/**
 * Encodes a string as a PDF literal string for printable ASCII or UTF-16BE hex with BOM (`<FEFF...>`)
 * so Korean/Unicode form names, values, and options never get mangled (#470).
 */
export function encodePdfUnicodeString(value: string): string {
  let ascii = true;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      ascii = false;
      break;
    }
  }
  if (ascii) {
    return `(${value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)")})`;
  }
  let hex = "FEFF";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

const PDF_ESC_BYTES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };

function parsePdfLiteralBytes(inner: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1] ?? "";
      if (/[0-7]/.test(next)) {
        const oct = /^[0-7]{1,3}/.exec(inner.slice(i + 1))?.[0] ?? next;
        bytes.push(Number.parseInt(oct, 8) & 0xff);
        i += oct.length;
        continue;
      }
      bytes.push(PDF_ESC_BYTES[next] ?? inner.charCodeAt(i + 1));
      i += 1;
      continue;
    }
    bytes.push(inner.charCodeAt(i) & 0xff);
  }
  return bytes;
}

function parsePdfHexBytes(inner: string): number[] {
  const hex = inner.replace(/\s+/g, "");
  const bytes: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  return bytes;
}

function decodeBomString(bytes: readonly number[]): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    }
    return out;
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(new Uint8Array(bytes.slice(3)));
  }
  return bytes.map((b) => String.fromCharCode(b)).join("");
}

/** Decodes a PDF literal string (handling escapes + octal) or hex string, including UTF-16BE BOM (#468, #475). */
export function decodePdfStringBytes(rawLiteralOrHex: string): string {
  const trimmed = rawLiteralOrHex.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    return decodeBomString(parsePdfHexBytes(trimmed.slice(1, -1)));
  }
  if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
    return decodeBomString(parsePdfLiteralBytes(trimmed.slice(1, -1)));
  }
  return trimmed;
}
