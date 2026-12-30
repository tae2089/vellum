import { encodePdfUnicodeString } from "../pdf-dict-strip.js";

const PDF_ESC_BYTES: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };

const PDF_DOC_ENCODING_MAP: Record<number, string> = {
  128: "\u2022",
  129: "\u2020",
  130: "\u2021",
  131: "\u2026",
  132: "\u2014",
  133: "\u2013",
  134: "\u0192",
  135: "\u2044",
  136: "\u2039",
  137: "\u203A",
  138: "\u2212",
  139: "\u2030",
  140: "\u201E",
  141: "\u201C",
  142: "\u201D",
  143: "\u2018",
  144: "\u2019",
  145: "\u201A",
  146: "\u2122",
  147: "\uFB01",
  148: "\uFB02",
  149: "\u0141",
  150: "\u0152",
  151: "\u0160",
  152: "\u0178",
  153: "\u017D",
  154: "\u0131",
  155: "\u0142",
  156: "\u0153",
  157: "\u0161",
  158: "\u017E",
  159: "\uFFFD",
  160: "\u20AC",
  173: "\u00AD",
};

const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true });
const UTF16BE_DECODER = new TextDecoder("utf-16be", { fatal: false });
const UTF16LE_DECODER = new TextDecoder("utf-16le", { fatal: false });

const HANGUL_RE = /[가-힣]/;
const TWO_HANGUL_RE = /^[가-힣]{2}$/;
const THREE_PLUS_HANGUL_RE = /^[가-힣]{3,}$/;
const KOREAN_PARTICLE_RE =
  /^(?:의|은|는|이|가|을|를|에|에서|에게|께|로|으로|과|와|도|만|님|씨|귀하)(?![가-힣])/;
const UNICODE_ALNUM_RE = /[\p{L}\p{N}]/u;

export { encodePdfUnicodeString };

function readEscapedLiteralByte(inner: string, pos: number): { byte?: number; nextPos: number } {
  const next = inner[pos + 1] ?? "";
  if (next === "\n" || next === "\r") {
    return { nextPos: pos + (next === "\r" && inner[pos + 2] === "\n" ? 2 : 1) };
  }
  if (/[0-7]/.test(next)) {
    const oct = /^[0-7]{1,3}/.exec(inner.slice(pos + 1))?.[0] ?? next;
    return { byte: Number.parseInt(oct, 8) & 0xff, nextPos: pos + oct.length };
  }
  return { byte: PDF_ESC_BYTES[next] ?? inner.charCodeAt(pos + 1), nextPos: pos + 1 };
}

function parseLiteralBytes(inner: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "\\" && i + 1 < inner.length) {
      const esc = readEscapedLiteralByte(inner, i);
      if (esc.byte !== undefined) bytes.push(esc.byte);
      i = esc.nextPos;
      continue;
    }
    bytes.push(inner.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(bytes);
}

function parseHexBytes(inner: string): Uint8Array {
  const compact = inner.replace(/\s+/g, "");
  const padded = compact.length % 2 === 1 ? `${compact}0` : compact;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodePdfDocEncoding(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    out += PDF_DOC_ENCODING_MAP[b] ?? String.fromCharCode(b);
  }
  return out;
}

/**
 * Decodes a PDF literal `(...)` or hex `<...>` metadata string across UTF-16BE/LE BOM,
 * UTF-8 BOM, strict multi-byte UTF-8, NUL-paired UTF-16BE hex, and PDFDocEncoding (#3957).
 */
export function decodePdfMetadataString(rawLiteralOrHex: string): string {
  const trimmed = rawLiteralOrHex.trim();
  const isHex = trimmed.startsWith("<") && !trimmed.startsWith("<<") && trimmed.endsWith(">");
  const isLit = trimmed.startsWith("(") && trimmed.endsWith(")");
  if (!isHex && !isLit) return trimmed;
  const bytes = isHex
    ? parseHexBytes(trimmed.slice(1, -1))
    : parseLiteralBytes(trimmed.slice(1, -1));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return UTF16BE_DECODER.decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return UTF16LE_DECODER.decode(bytes.subarray(2));
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    try {
      return UTF8_STRICT.decode(bytes.subarray(3));
    } catch {
      return decodePdfDocEncoding(bytes.subarray(3));
    }
  }
  if (bytes.some((b) => b >= 0x80)) {
    try {
      return UTF8_STRICT.decode(bytes);
    } catch {
      // Fall through to UTF-16BE hex heuristic or PDFDocEncoding.
    }
  }
  if (isHex && bytes.length >= 4 && bytes.length % 2 === 0 && bytes.includes(0)) {
    return UTF16BE_DECODER.decode(bytes);
  }
  return decodePdfDocEncoding(bytes);
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[0-9A-Za-z_]/.test(ch);
}

function hasNonAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x7f) return true;
  }
  return false;
}

function isValidUnicodeBoundary(
  token: string,
  prev: string | undefined,
  next: string | undefined,
  after: string,
): boolean {
  if (token.length === 1) {
    return (
      (prev === undefined || !UNICODE_ALNUM_RE.test(prev)) &&
      (next === undefined || !UNICODE_ALNUM_RE.test(next))
    );
  }
  if (TWO_HANGUL_RE.test(token)) {
    const prevOk = prev === undefined || !HANGUL_RE.test(prev);
    const nextOk = next === undefined || !HANGUL_RE.test(next) || KOREAN_PARTICLE_RE.test(after);
    return prevOk && nextOk;
  }
  if (THREE_PLUS_HANGUL_RE.test(token)) {
    return prev === undefined || !HANGUL_RE.test(prev);
  }
  const firstAlnum = UNICODE_ALNUM_RE.test(token[0] ?? "");
  const lastAlnum = UNICODE_ALNUM_RE.test(token[token.length - 1] ?? "");
  return (
    (!firstAlnum || prev === undefined || !UNICODE_ALNUM_RE.test(prev)) &&
    (!lastAlnum || next === undefined || !UNICODE_ALNUM_RE.test(next))
  );
}

function isValidBoundaryMatch(text: string, idx: number, token: string): boolean {
  const prev = idx > 0 ? text[idx - 1] : undefined;
  const after = text.slice(idx + token.length);
  const next = after[0];
  if (hasNonAscii(token)) return isValidUnicodeBoundary(token, prev, next, after);
  const startOk =
    !isAsciiWordChar(token[0]) ||
    !isAsciiWordChar(prev) ||
    (token.includes("@") && text.slice(Math.max(0, idx - 7), idx).toLowerCase() === "mailto:");
  const endOk = !isAsciiWordChar(token[token.length - 1]) || !isAsciiWordChar(next);
  return startOk && endOk;
}

/** Finds boundary-safe case-insensitive spans for `token` inside decoded text (#960, #3957). */
export function findTokenSpansWithBoundary(text: string, token: string): Array<[number, number]> {
  const clean = token.trim();
  const minLen = hasNonAscii(clean) ? 1 : 2;
  if (clean.length < minLen || text.length < clean.length) return [];
  const lowerText = text.toLowerCase();
  const lowerTok = clean.toLowerCase();
  const spans: Array<[number, number]> = [];
  let from = 0;
  while (from <= lowerText.length - lowerTok.length) {
    const idx = lowerText.indexOf(lowerTok, from);
    if (idx < 0) break;
    if (isValidBoundaryMatch(text, idx, clean)) {
      const start =
        clean.includes("@") && text.slice(Math.max(0, idx - 7), idx).toLowerCase() === "mailto:"
          ? idx - 7
          : idx;
      spans.push([start, idx + clean.length]);
      from = idx + clean.length;
      continue;
    }
    from = idx + 1;
  }
  return spans;
}

export function matchesMetadataToken(text: string, token: string): boolean {
  return findTokenSpansWithBoundary(text, token).length > 0;
}

function mergeSpans(spans: Array<[number, number]>): Array<[number, number]> {
  if (spans.length <= 1) return spans;
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: Array<[number, number]> = [spans[0]];
  for (let i = 1; i < spans.length; i++) {
    const prev = out[out.length - 1];
    const cur = spans[i];
    if (cur[0] <= prev[1]) prev[1] = Math.max(prev[1], cur[1]);
    else out.push(cur);
  }
  return out;
}

/** Removes all boundary-matched redacted tokens (longest-first) and tidies whitespace. */
export function scrubRedactedTokensFromText(
  text: string,
  tokens: readonly string[],
): { text: string; matchedTokens: string[] } {
  const ordered = [...new Set(tokens.map((t) => t.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  const allSpans: Array<[number, number]> = [];
  const matchedTokens: string[] = [];
  for (const token of ordered) {
    const spans = findTokenSpansWithBoundary(text, token);
    if (spans.length === 0) continue;
    matchedTokens.push(token);
    allSpans.push(...spans);
  }
  if (allSpans.length === 0) return { text, matchedTokens: [] };
  const merged = mergeSpans(allSpans);
  let out = "";
  let cur = 0;
  for (const [s, e] of merged) {
    out += text.slice(cur, s);
    cur = e;
  }
  out += text.slice(cur);
  return { text: out.replace(/\s{2,}/g, " ").trim(), matchedTokens };
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9A-Fa-f]+);/g, (_m, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number.parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function scrubXmlStartTag(
  xml: string,
  start: number,
  scrubSegment: (raw: string) => string,
): { out: string; next: number } {
  let i = start;
  let out = "";
  let quote: string | null = null;
  let attrStart = -1;
  while (i < xml.length) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) {
        out += scrubSegment(xml.slice(attrStart, i));
        out += ch;
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      attrStart = i + 1;
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
    if (ch === ">") break;
  }
  if (quote) out += xml.slice(attrStart);
  return { out, next: i };
}

const XML_VERBATIM_DELIMS: ReadonlyArray<readonly [string, string]> = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
];

function findVerbatimXmlTokenEnd(xml: string, pos: number): number | null {
  for (const [open, close] of XML_VERBATIM_DELIMS) {
    if (xml.startsWith(open, pos)) {
      const end = xml.indexOf(close, pos + open.length);
      return end < 0 ? xml.length : end + close.length;
    }
  }
  return null;
}

/**
 * Scrubs redacted tokens inside XMP XML element text nodes and quoted attributes using a
 * state-machine tokenizer that preserves comments, CDATA, processing instructions, and `>`
 * inside quoted attribute values (#3957, #4050).
 */
export function scrubXmpXmlText(
  xml: string,
  tokens: readonly string[],
): { xml: string; matchedTokens: string[] } {
  const matched = new Set<string>();
  const scrubSegment = (raw: string): string => {
    const decoded = decodeXmlEntities(raw);
    const res = scrubRedactedTokensFromText(decoded, tokens);
    if (res.matchedTokens.length === 0) return raw;
    for (const t of res.matchedTokens) matched.add(t);
    return escapeXmlText(res.text);
  };
  let out = "";
  let i = 0;
  while (i < xml.length) {
    if (xml[i] !== "<") {
      const nextLt = xml.indexOf("<", i);
      const end = nextLt < 0 ? xml.length : nextLt;
      out += scrubSegment(xml.slice(i, end));
      i = end;
      continue;
    }
    const verbatimEnd = findVerbatimXmlTokenEnd(xml, i);
    if (verbatimEnd !== null) {
      out += xml.slice(i, verbatimEnd);
      i = verbatimEnd;
      continue;
    }
    const tag = scrubXmlStartTag(xml, i, scrubSegment);
    out += tag.out;
    i = tag.next;
  }
  return { xml: out, matchedTokens: [...matched] };
}
