/**
 * Byte-preserving Latin-1 helpers for PDF object/dictionary manipulation (#396).
 * Unlike WHATWG `TextDecoder("latin1")` (which remaps 0x80..0x9F via Windows-1252)
 * or `TextEncoder` (which UTF-8-expands >= 0x80), these keep a strict 1:1 byte mapping.
 */
const LATIN1_DECODER = new TextDecoder("latin1");

/** Fast native Latin-1 decoding for ASCII/token PDF sections (header, trailer, dicts) (#447). */
export function decodeLatin1Fast(bytes: Uint8Array): string {
  return LATIN1_DECODER.decode(bytes);
}

/** Decodes only the trailer tail of a PDF without touching multi-MB binary streams (#447). */
export function decodeTrailerTail(bytes: Uint8Array, tailLen = 65_536): string {
  const start = Math.max(0, bytes.length - tailLen);
  return LATIN1_DECODER.decode(bytes.subarray(start));
}

export function decodeRawLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return out;
}

export function encodeRawLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

/** Returns true if `text` contains any character outside printable ASCII (`0x20..0x7E`, plus whitespace). */
export function hasNonAsciiText(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7e) return true;
  }
  return false;
}

/** Encodes text as PDF UTF-16BE hex `<FEFF...>` when non-ASCII, or escaped literal `(...)` for ASCII (#801, #824). */
export function encodePdfTextString(text: string): string {
  if (!hasNonAsciiText(text)) {
    return `(${text.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)")})`;
  }
  let hex = "FEFF";
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function isPdfWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\0";
}

function scanLiteralString(text: string, start: number): number {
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

function scanHexString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== ">") i += 1;
  return i < text.length ? i + 1 : i;
}

function stepCompactChar(
  text: string,
  i: number,
): { next: number; chunk: string; isSpace: boolean } {
  const ch = text[i] ?? "";
  if (ch === "(") {
    const end = scanLiteralString(text, i);
    return { next: end, chunk: text.slice(i, end), isSpace: false };
  }
  if (ch === "<" && text[i + 1] === "<") return { next: i + 2, chunk: "<<", isSpace: false };
  if (ch === "<") {
    const end = scanHexString(text, i);
    return { next: end, chunk: text.slice(i, end), isSpace: false };
  }
  if (ch === "%") {
    let j = i;
    while (j < text.length && text[j] !== "\n" && text[j] !== "\r") j += 1;
    return { next: j, chunk: "", isSpace: true };
  }
  if (isPdfWhitespace(ch)) return { next: i + 1, chunk: "", isSpace: true };
  return { next: i + 1, chunk: ch, isSpace: false };
}

/**
 * Strips `%` comments and collapses redundant whitespace in a PDF dictionary
 * while keeping literal `(...)` and hex `<...>` string contents byte-for-byte intact (#396).
 */
export function compactPdfDictPreservingStrings(text: string): string {
  let out = "";
  let i = 0;
  let pendingSpace = false;

  while (i < text.length) {
    const step = stepCompactChar(text, i);
    i = step.next;
    if (step.isSpace) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace && out.length > 0) out += " ";
    pendingSpace = false;
    out += step.chunk;
  }
  return out;
}
