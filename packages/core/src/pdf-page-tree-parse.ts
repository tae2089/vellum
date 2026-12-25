import { decodeLatin1Fast } from "./pdf-raw-latin1.js";

export type PdfBoxTuple = readonly [number, number, number, number];

export interface TrailerMeta {
  size?: number;
  rootRef?: string;
  infoRef?: string;
  idFirstHex?: string;
}

function findPdfParenStringEnd(text: string, openIdx: number): number {
  let depth = 1;
  let i = openIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    i += 1;
  }
  return i;
}

function findPdfCommentEnd(text: string, startIdx: number): number {
  let i = startIdx;
  while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i += 1;
  return i;
}

/** Strips PDF `%...` comments outside literal `(...)` strings (#911, #912). */
export function stripPdfComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (ch === "(") {
      const end = findPdfParenStringEnd(text, i);
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "%") {
      i = findPdfCommentEnd(text, i);
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Extracts the inner content of a balanced `[ ... ]` PDF array starting at `openBracketIdx`,
 * skipping `%` comments and backslash-escaped `(...)` literal strings (#912, #926).
 */
export function extractBalancedArrayInner(
  text: string,
  openBracketIdx: number,
): { inner: string; end: number } | null {
  if (text[openBracketIdx] !== "[") return null;
  let depth = 1;
  let i = openBracketIdx + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "(") {
      i = findPdfParenStringEnd(text, i);
      continue;
    }
    if (ch === "%") {
      i = findPdfCommentEnd(text, i);
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return { inner: text.slice(openBracketIdx + 1, i), end: i + 1 };
    }
    i += 1;
  }
  return null;
}

/** Finds the balanced `<< ... >>` dict span starting at `openIdx`, skipping comments and strings. */
export function extractBalancedDictSpan(
  text: string,
  openIdx: number,
): { text: string; end: number } | null {
  if (text[openIdx] !== "<" || text[openIdx + 1] !== "<") return null;
  let depth = 1;
  let i = openIdx + 2;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "(") {
      i = findPdfParenStringEnd(text, i);
      continue;
    }
    if (ch === "%") {
      i = findPdfCommentEnd(text, i);
      continue;
    }
    if (ch === "<" && text[i + 1] === "<") {
      depth += 1;
      i += 2;
      continue;
    }
    if (ch === ">" && text[i + 1] === ">") {
      depth -= 1;
      i += 2;
      if (depth === 0) return { text: text.slice(openIdx, i), end: i };
      continue;
    }
    i += 1;
  }
  return null;
}

/** Generates a 32-char uppercase hex string suitable for a refreshed PDF `/ID` second slot (#927). */
export function generateFreshPdfIdHex(): string {
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return [...bytes].map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
}

/** Parses `/ID [<first> <second>]` or `/ID [(first) (second)]` first value as hex (#927). */
export function extractFirstTrailerIdHex(trailerSlice: string): string | null {
  const idKey = /\/ID\s*\[/.exec(trailerSlice);
  if (!idKey) return null;
  const arr = extractBalancedArrayInner(trailerSlice, idKey.index + idKey[0].length - 1);
  if (!arr) return null;
  const inner = stripPdfComments(arr.inner).trim();
  const hexMatch = /^<([0-9A-Fa-f]+)>/.exec(inner);
  if (hexMatch?.[1]) return hexMatch[1].toUpperCase();
  const litMatch = /^\(([^)]*)\)/.exec(inner);
  if (litMatch?.[1] !== undefined) {
    let hex = "";
    for (let i = 0; i < litMatch[1].length; i++) {
      hex += litMatch[1].charCodeAt(i).toString(16).toUpperCase().padStart(2, "0");
    }
    return hex;
  }
  return null;
}

function parseBoxFromArrayText(raw: string): PdfBoxTuple | null {
  const m = /\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(stripPdfComments(raw));
  if (!m) return null;
  const vals = [
    Number.parseFloat(m[1] ?? "0"),
    Number.parseFloat(m[2] ?? "0"),
    Number.parseFloat(m[3] ?? "0"),
    Number.parseFloat(m[4] ?? "0"),
  ];
  if (vals.some((v) => !Number.isFinite(v))) return null;
  return [
    Math.min(vals[0] ?? 0, vals[2] ?? 0),
    Math.min(vals[1] ?? 0, vals[3] ?? 0),
    Math.max(vals[0] ?? 0, vals[2] ?? 0),
    Math.max(vals[1] ?? 0, vals[3] ?? 0),
  ];
}

/** Parses inline `/Key [x0 y0 x1 y1]` or indirect `/Key N 0 R` PDF box arrays (#914). */
export function parseBoxEntry(
  dict: string,
  key: string,
  objMap: ReadonlyMap<number, string>,
): PdfBoxTuple | null {
  const clean = stripPdfComments(dict);
  const inline = new RegExp(`\\/${key}\\s*\\[`).exec(clean);
  if (inline) {
    const arr = extractBalancedArrayInner(clean, inline.index + inline[0].length - 1);
    if (arr) return parseBoxFromArrayText(`[${arr.inner}]`);
  }
  const indirect = new RegExp(`\\/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(clean);
  if (indirect?.[1]) {
    const target = objMap.get(Number.parseInt(indirect[1], 10));
    if (target) return parseBoxFromArrayText(target);
  }
  return null;
}

export function intersectBoxes(a: PdfBoxTuple, b: PdfBoxTuple): PdfBoxTuple {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[2], b[2]);
  const y1 = Math.min(a[3], b[3]);
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : a;
}

export function parseRefList(text: string): string[] {
  const clean = stripPdfComments(text);
  const refs: string[] = [];
  for (const m of clean.matchAll(/(\d+\s+\d+\s+R)\b/g)) {
    if (m[1]) refs.push(m[1]);
  }
  return refs;
}

export function resolveArrayInner(
  dict: string,
  key: string,
  objMap: ReadonlyMap<number, string>,
): string | null {
  const keyRe = new RegExp(`\\/${key}\\s*\\[`, "g");
  let km = keyRe.exec(dict);
  while (km) {
    const before = dict.slice(0, km.index);
    const lineStart = Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r"));
    if (!before.slice(lineStart + 1).includes("%")) {
      const arr = extractBalancedArrayInner(dict, km.index + km[0].length - 1);
      return arr ? arr.inner : null;
    }
    km = keyRe.exec(dict);
  }
  const indirect = new RegExp(`\\/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(stripPdfComments(dict));
  if (!indirect?.[1]) return null;
  const targetBody = objMap.get(Number.parseInt(indirect[1], 10));
  if (!targetBody) return null;
  const trimmed = targetBody.trim();
  if (trimmed.startsWith("[")) {
    const arr = extractBalancedArrayInner(trimmed, 0);
    return arr ? arr.inner : null;
  }
  return `${Number.parseInt(indirect[1], 10)} 0 R`;
}

export function mergeTrailerMeta(target: TrailerMeta, dictText: string): void {
  const clean = stripPdfComments(dictText);
  if (target.size === undefined) {
    const s = /\/Size\s+(\d+)/.exec(clean)?.[1];
    if (s) target.size = Number.parseInt(s, 10);
  }
  if (!target.rootRef) {
    const r = /\/Root\s+(\d+\s+\d+\s+R)/.exec(clean)?.[1];
    if (r) target.rootRef = r;
  }
  if (!target.infoRef) {
    const info = /\/Info\s+(\d+\s+\d+\s+R)/.exec(clean)?.[1];
    if (info) target.infoRef = info;
  }
  if (!target.idFirstHex) {
    const idHex = extractFirstTrailerIdHex(dictText);
    if (idHex) target.idFirstHex = idHex;
  }
}

export function scanTrailerDictsIntoMeta(pdfBytes: Uint8Array, meta: TrailerMeta): void {
  const scanText =
    pdfBytes.byteLength <= 4 * 1024 * 1024
      ? decodeLatin1Fast(pdfBytes)
      : decodeLatin1Fast(pdfBytes.subarray(0, 65536));
  const matches = [...scanText.matchAll(/trailer\s*<</g)];
  for (let i = matches.length - 1; i >= 0; i--) {
    const idx = matches[i]?.index;
    if (idx === undefined) continue;
    const startDict = scanText.indexOf("<<", idx);
    const span = startDict >= 0 ? extractBalancedDictSpan(scanText, startDict) : null;
    if (span) mergeTrailerMeta(meta, span.text);
  }
}
