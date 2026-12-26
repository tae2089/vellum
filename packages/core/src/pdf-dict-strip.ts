function isPdfDelimiterOrSpace(ch: string | undefined): boolean {
  return ch === undefined || /[\s/<>[\]()]/.test(ch);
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
  if (ch === "(") return skipBalancedParens(text, i);
  if (ch === "<" && text[i + 1] === "<") {
    state.dictDepth += 1;
    return i + 2;
  }
  if (ch === ">" && text[i + 1] === ">") {
    state.dictDepth -= 1;
    return i + 2;
  }
  if (ch === "<") {
    let j = i + 1;
    while (j < text.length && text[j] !== ">") j += 1;
    return j + 1;
  }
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
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
  if (i >= text.length) return i;
  const ch = text[i];
  if (ch === "(") return skipBalancedParens(text, i);
  if (ch === "[" || (ch === "<" && text[i + 1] === "<")) {
    return skipBalancedDictOrArray(text, i);
  }
  if (ch === "<") {
    i += 1;
    while (i < text.length && text[i] !== ">") i += 1;
    return i < text.length ? i + 1 : i;
  }
  const refMatch = /^\d+\s+\d+\s+R(?=$|[\s/<>[\]()])/.exec(text.slice(i));
  if (refMatch) return i + refMatch[0].length;
  if (ch === "/") i += 1;
  while (i < text.length && !isPdfDelimiterOrSpace(text[i])) i += 1;
  return i;
}

/**
 * Removes every occurrence of `key` and its full balanced PDF value (including nested
 * `<< ... >>`, `[ ... ]`, escaped `(...)`, `<...>`, `N G R`, or `/Name`) (#418).
 */
export function stripBalancedPdfDictEntry(
  dictText: string,
  key: string,
): { text: string; removed: number } {
  let out = "";
  let i = 0;
  let removed = 0;
  while (i < dictText.length) {
    const ch = dictText[i];
    if (ch === "(") {
      const end = skipBalancedParens(dictText, i);
      out += dictText.slice(i, end);
      i = end;
      continue;
    }
    if (
      dictText.startsWith(key, i) &&
      (i === 0 || isPdfDelimiterOrSpace(dictText[i - 1])) &&
      isPdfDelimiterOrSpace(dictText[i + key.length])
    ) {
      const valueEnd = skipPdfValue(dictText, i + key.length);
      removed += 1;
      i = valueEnd;
      continue;
    }
    out += ch ?? "";
    i += 1;
  }
  return { text: out, removed };
}

/**
 * Finds the balanced `<< ... >>` dictionary value for `key` (ignoring nested dicts/strings) (#473).
 */
export function findBalancedDictRange(
  text: string,
  key: string,
): { start: number; end: number; dictStart: number; dictEnd: number } | null {
  let i = 0;
  while (i < text.length) {
    if (text[i] === "(") {
      i = skipBalancedParens(text, i);
      continue;
    }
    if (
      text.startsWith(key, i) &&
      (i === 0 || isPdfDelimiterOrSpace(text[i - 1])) &&
      isPdfDelimiterOrSpace(text[i + key.length])
    ) {
      let j = i + key.length;
      while (j < text.length && /\s/.test(text[j] ?? "")) j += 1;
      if (text[j] === "<" && text[j + 1] === "<") {
        const dictEnd = skipBalancedDictOrArray(text, j);
        return { start: i, end: dictEnd, dictStart: j, dictEnd };
      }
      i = j;
      continue;
    }
    i += 1;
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
