import type { ParsedIndirectObject } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";

export interface ChoiceOptionItem {
  value: string;
  label: string;
}

const ESCAPE_MAP: Record<string, number> = { n: 0x0a, r: 0x0d, t: 0x09, b: 0x08, f: 0x0c };

function readPdfEscape(text: string, slashIdx: number, out: number[]): number {
  const next = text[slashIdx + 1] ?? "";
  if (next === "\r" && text[slashIdx + 2] === "\n") return slashIdx + 3;
  if (next === "\n" || next === "\r") return slashIdx + 2;
  const mapped = ESCAPE_MAP[next];
  if (mapped !== undefined) {
    out.push(mapped);
    return slashIdx + 2;
  }
  if (/[0-7]/.test(next)) {
    const oct = /^[0-7]{1,3}/.exec(text.slice(slashIdx + 1))?.[0] ?? "";
    out.push(Number.parseInt(oct, 8) & 0xff);
    return slashIdx + 1 + oct.length;
  }
  out.push((next.charCodeAt(0) || 0) & 0xff);
  return slashIdx + 2;
}

function decodePdfBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return decodeRawLatin1(bytes);
}

function readPdfLiteralAt(text: string, openIdx: number): { value: string; nextIdx: number } {
  const out: number[] = [];
  let depth = 1;
  let i = openIdx + 1;
  while (i < text.length && depth > 0) {
    const ch = text[i] ?? "";
    if (ch === "\\") {
      i = readPdfEscape(text, i, out);
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { value: decodePdfBytes(new Uint8Array(out)), nextIdx: i + 1 };
    }
    out.push(ch.charCodeAt(0) & 0xff);
    i += 1;
  }
  return { value: decodePdfBytes(new Uint8Array(out)), nextIdx: i };
}

function readPdfHexAt(text: string, openIdx: number): { value: string; nextIdx: number } {
  const closeIdx = text.indexOf(">", openIdx + 1);
  if (closeIdx === -1) return { value: "", nextIdx: text.length };
  const hex = text.slice(openIdx + 1, closeIdx).replace(/\s+/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return { value: decodePdfBytes(bytes), nextIdx: closeIdx + 1 };
}

function skipWs(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i] ?? "")) i += 1;
  return i;
}

function readPdfStringAt(text: string, start: number): { value: string; nextIdx: number } | null {
  const i = skipWs(text, start);
  if (text[i] === "(") return readPdfLiteralAt(text, i);
  if (text[i] === "<" && text[i + 1] !== "<") return readPdfHexAt(text, i);
  return null;
}

export function readDictStringField(dict: string, key: string): string | null {
  const match = new RegExp(`/${key}\\s*(?=[(<])`).exec(dict);
  if (!match) return null;
  const parsed = readPdfStringAt(dict, match.index + match[0].length);
  return parsed ? parsed.value : null;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") {
      i = readPdfLiteralAt(text, i).nextIdx - 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseOptPairAt(
  arrayBody: string,
  openIdx: number,
): { item: ChoiceOptionItem | null; nextIdx: number } {
  const first = readPdfStringAt(arrayBody, openIdx + 1);
  const second = first ? readPdfStringAt(arrayBody, first.nextIdx) : null;
  const closeIdx = arrayBody.indexOf("]", second?.nextIdx ?? first?.nextIdx ?? openIdx + 1);
  return {
    item: first ? { value: first.value, label: second?.value ?? first.value } : null,
    nextIdx: closeIdx === -1 ? arrayBody.length : closeIdx + 1,
  };
}

function parseOptArrayBody(
  arrayBody: string,
  maxOptions: number,
): { items: ChoiceOptionItem[]; truncated: boolean } {
  const items: ChoiceOptionItem[] = [];
  let i = 0;
  while (i < arrayBody.length) {
    i = skipWs(arrayBody, i);
    const ch = arrayBody[i];
    if (!ch || ch === "]") break;
    if (items.length >= maxOptions) return { items, truncated: true };
    if (ch === "[") {
      const pair = parseOptPairAt(arrayBody, i);
      if (pair.item) items.push(pair.item);
      i = pair.nextIdx;
      continue;
    }
    const single = readPdfStringAt(arrayBody, i);
    if (single) {
      items.push({ value: single.value, label: single.value });
      i = single.nextIdx;
    } else {
      i += 1;
    }
  }
  return { items, truncated: false };
}

function parseStringArrayBody(arrayBody: string, maxItems: number): string[] {
  const values: string[] = [];
  let i = 0;
  while (i < arrayBody.length && values.length < maxItems) {
    i = skipWs(arrayBody, i);
    if (!arrayBody[i] || arrayBody[i] === "]") break;
    const item = readPdfStringAt(arrayBody, i);
    if (item) {
      values.push(item.value);
      i = item.nextIdx;
    } else {
      i += 1;
    }
  }
  return values;
}

export function getDecodedIndirectObj(
  objNum: number,
  objMap: Map<number, ParsedIndirectObject>,
  decodedCache: Map<number, string>,
): string | null {
  const cached = decodedCache.get(objNum);
  if (cached !== undefined) return cached;
  const obj = objMap.get(objNum);
  if (!obj) return null;
  const decoded = decodeRawLatin1(obj.bodyBytes);
  decodedCache.set(objNum, decoded);
  return decoded;
}

function resolveIndirectText(
  text: string,
  start: number,
  objMap: Map<number, ParsedIndirectObject>,
  decodedCache: Map<number, string>,
): string | null {
  const refMatch = /^(\d+)\s+\d+\s+R\b/.exec(text.slice(start));
  if (!refMatch?.[1]) return null;
  return getDecodedIndirectObj(Number.parseInt(refMatch[1], 10), objMap, decodedCache);
}

export function readInheritedField<T>(
  dict: string,
  objMap: Map<number, ParsedIndirectObject>,
  decodedCache: Map<number, string>,
  extractor: (d: string) => T | null,
): T | null {
  let current: string | null = dict;
  const visited = new Set<number>();
  while (current !== null) {
    const val = extractor(current);
    if (val !== null) return val;
    const parentMatch = /\/Parent\s+(\d+)\s+\d+\s+R\b/.exec(current);
    if (!parentMatch?.[1]) break;
    const parentNum = Number.parseInt(parentMatch[1], 10);
    if (visited.has(parentNum)) break;
    visited.add(parentNum);
    current = getDecodedIndirectObj(parentNum, objMap, decodedCache);
  }
  return null;
}

export function extractOptFromDict(
  dict: string,
  objMap: Map<number, ParsedIndirectObject>,
  decodedCache: Map<number, string>,
  maxOptions: number,
): { items: ChoiceOptionItem[]; truncated: boolean } | null {
  const match = /\/Opt\s*/.exec(dict);
  if (!match) return null;
  const rawStart = skipWs(dict, match.index + match[0].length);
  let target = dict;
  let openIdx = rawStart;
  if (dict[rawStart] !== "[") {
    const resolved = resolveIndirectText(dict, rawStart, objMap, decodedCache);
    if (!resolved) return null;
    target = resolved;
    openIdx = target.indexOf("[");
    if (openIdx === -1) return null;
  }
  const closeIdx = findMatchingBracket(target, openIdx);
  if (closeIdx === -1) return null;
  return parseOptArrayBody(target.slice(openIdx + 1, closeIdx), maxOptions);
}

export function extractValuesFromDict(
  dict: string,
  objMap: Map<number, ParsedIndirectObject>,
  decodedCache: Map<number, string>,
  maxItems: number,
): string[] | null {
  const match = /\/V(?=[\s[(<])/.exec(dict);
  if (!match) return null;
  const rawStart = skipWs(dict, match.index + match[0].length);
  let target = dict;
  let start = rawStart;
  if (target[start] !== "[" && target[start] !== "(" && target[start] !== "<") {
    const resolved = resolveIndirectText(target, start, objMap, decodedCache);
    if (!resolved) return null;
    target = resolved;
    start = skipWs(target, 0);
  }
  if (target[start] === "[") {
    const closeIdx = findMatchingBracket(target, start);
    if (closeIdx === -1) return null;
    return parseStringArrayBody(target.slice(start + 1, closeIdx), maxItems);
  }
  const single = readPdfStringAt(target, start);
  return single ? [single.value] : null;
}

export function readFlagsFromDict(dict: string): number | null {
  const m = /\/Ff\s+(-?\d+)\b/.exec(dict);
  return m?.[1] ? Number.parseInt(m[1], 10) : null;
}
