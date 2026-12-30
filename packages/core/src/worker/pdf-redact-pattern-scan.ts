import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { decodePdfStreamBytes } from "../pdf-string-decode.js";
import {
  buildFontRegistry,
  extractStringsAndOperators,
  type FontRegistry,
} from "../redaction-verify-text.js";
import {
  addLoc,
  type EntryMapItem,
  getVal,
  type LocMap,
  parseRef,
  parseRefs,
  resolveDict,
  textMatchesQueryTerms,
} from "./pdf-redact-remaining-terms.js";

const UTF8_DEC = new TextDecoder("utf-8", { fatal: false });
const UTF16BE_DEC = new TextDecoder("utf-16be", { fatal: false });
const UTF16LE_DEC = new TextDecoder("utf-16le", { fatal: false });
const SIMPLE_ESCAPES = new Map<number, number>([
  [0x6e, 0x0a],
  [0x72, 0x0d],
  [0x74, 0x09],
  [0x62, 0x08],
  [0x66, 0x0c],
]);

function decodePatternStream(entry: EntryMapItem): Uint8Array | null {
  if (!entry.stream) return null;
  const decoded = decodePdfStreamBytes(entry.dict, entry.stream);
  return decoded.ok ? decoded.data : null;
}

function parseOctalEscape(bytes: Uint8Array, start: number): { value: number; step: number } {
  let val = (bytes[start + 1] ?? 0) - 0x30;
  let step = 1;
  for (let off = 2; off <= 3; off++) {
    const d = bytes[start + off];
    if (d === undefined || d < 0x30 || d > 0x37) break;
    val = (val << 3) | (d - 0x30);
    step++;
  }
  return { value: val & 0xff, step };
}

function pushEscape(bytes: Uint8Array, i: number, out: number[]): number {
  const next = bytes[i + 1] ?? 0;
  const mapped = SIMPLE_ESCAPES.get(next);
  if (mapped !== undefined) {
    out.push(mapped);
    return i + 1;
  }
  if (next === 0x0d) return i + (bytes[i + 2] === 0x0a ? 2 : 1);
  if (next === 0x0a) return i + 1;
  if (next >= 0x30 && next <= 0x37) {
    const oct = parseOctalEscape(bytes, i);
    out.push(oct.value);
    return i + oct.step;
  }
  out.push(next);
  return i + 1;
}

function unescapeLiteral(bytes: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    if (b === 0x5c && i + 1 < bytes.length) i = pushEscape(bytes, i, out);
    else out.push(b);
  }
  return new Uint8Array(out);
}

function decodeHex(bytes: Uint8Array): Uint8Array {
  const nibbles: number[] = [];
  for (const b of bytes) {
    if (b >= 0x30 && b <= 0x39) nibbles.push(b - 0x30);
    else if (b >= 0x61 && b <= 0x66) nibbles.push(b - 0x61 + 10);
    else if (b >= 0x41 && b <= 0x46) nibbles.push(b - 0x41 + 10);
  }
  const out = new Uint8Array(Math.ceil(nibbles.length / 2));
  for (let i = 0; i < nibbles.length; i += 2) {
    out[i >> 1] = ((nibbles[i] ?? 0) << 4) | (nibbles[i + 1] ?? 0);
  }
  return out;
}

function decodeTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return UTF16BE_DEC.decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return UTF16LE_DEC.decode(bytes.subarray(2));
  }
  return UTF8_DEC.decode(bytes);
}

function readLiteralEnd(data: Uint8Array, start: number): number {
  let j = start + 1;
  let depth = 1;
  while (j < data.length && depth > 0) {
    const ch = data[j];
    if (ch === 0x5c) {
      j += 2;
      continue;
    }
    if (ch === 0x28) depth++;
    else if (ch === 0x29) depth--;
    j++;
  }
  return j;
}

function readHexEnd(data: Uint8Array, start: number): number {
  let j = start + 1;
  while (j < data.length && data[j] !== 0x3e) j++;
  return j;
}

function extractPatternText(decoded: Uint8Array): string {
  let out = "";
  for (let i = 0; i < decoded.length; i++) {
    const b = decoded[i];
    if (b === 0x25) {
      while (i < decoded.length && decoded[i] !== 0x0a && decoded[i] !== 0x0d) i++;
    } else if (b === 0x28) {
      const end = readLiteralEnd(decoded, i);
      out += decodeTextBytes(unescapeLiteral(decoded.subarray(i + 1, Math.max(i + 1, end - 1))));
      i = end - 1;
    } else if (b === 0x3c && decoded[i + 1] !== 0x3c) {
      const end = readHexEnd(decoded, i);
      out += decodeTextBytes(decodeHex(decoded.subarray(i + 1, end)));
      i = end;
    } else if (b === 0x54 || b === 0x27 || b === 0x22) {
      out += " ";
    }
  }
  return `${out} ${decodeRawLatin1(decoded)}`;
}

function collectSubdictIds(
  resDict: string,
  cat: string,
  map: ReadonlyMap<number, EntryMapItem>,
): number[] {
  const raw = getVal(resDict, cat);
  if (!raw) return [];
  const sub = resolveDict(raw, map);
  const out: number[] = [];
  for (const e of scanPdfDictEntries(sub)) {
    const id = parseRef(sub.slice(e.valueStart, e.valueEnd));
    if (id > 0) out.push(id);
  }
  return out;
}

function collectApIds(dict: string, map: ReadonlyMap<number, EntryMapItem>): number[] {
  const apRaw = getVal(dict, "/AP");
  if (!apRaw) return [];
  const apDict = resolveDict(apRaw, map);
  const out: number[] = [];
  for (const key of ["/N", "/R", "/D"]) {
    const subRaw = getVal(apDict, key);
    if (!subRaw) continue;
    const id = parseRef(subRaw);
    if (id > 0) {
      const e = map.get(id);
      if (e?.stream) out.push(id);
      else if (e) out.push(...parseRefs(e.dict));
    } else if (subRaw.trimStart().startsWith("<<")) {
      out.push(...parseRefs(subRaw));
    }
  }
  return out;
}

function isTilingPattern(entry: EntryMapItem): boolean {
  return getVal(entry.dict, "/PatternType") === "1";
}

function extendFontMap(
  inherited: ReadonlyMap<string, number>,
  dict: string,
  map: ReadonlyMap<number, EntryMapItem>,
): Map<string, number> {
  const fonts = new Map(inherited);
  const resRaw = getVal(dict, "/Resources");
  if (!resRaw) return fonts;
  const fontRaw = getVal(resolveDict(resRaw, map), "/Font");
  if (!fontRaw) return fonts;
  const fontDict = resolveDict(fontRaw, map);
  for (const e of scanPdfDictEntries(fontDict)) {
    const id = parseRef(fontDict.slice(e.valueStart, e.valueEnd));
    if (id > 0) fonts.set(e.key, id);
  }
  return fonts;
}

function patternMatches(
  entry: EntryMapItem,
  fontMap: ReadonlyMap<string, number>,
  registry: FontRegistry,
  terms: readonly string[],
): boolean {
  const decoded = decodePatternStream(entry);
  if (!decoded) return false;
  const corpus: string[] = [];
  extractStringsAndOperators(decodeRawLatin1(decoded), fontMap, registry, corpus, []);
  const combined = `${extractPatternText(decoded)} ${corpus.join(" ")}`;
  return textMatchesQueryTerms(combined, terms);
}

function pushChildResources(
  dict: string,
  fonts: ReadonlyMap<string, number>,
  map: ReadonlyMap<number, EntryMapItem>,
  visited: Set<number>,
  stack: Array<{ id: number; fonts: ReadonlyMap<string, number> }>,
): void {
  const resRaw = getVal(dict, "/Resources");
  if (!resRaw) return;
  const resDict = resolveDict(resRaw, map);
  for (const cat of ["/Pattern", "/XObject"]) {
    for (const cid of collectSubdictIds(resDict, cat, map)) {
      if (!visited.has(cid)) stack.push({ id: cid, fonts });
    }
  }
}

interface PatternScanCtx {
  map: ReadonlyMap<number, EntryMapItem>;
  registry: FontRegistry;
  terms: readonly string[];
  seenPatterns: Set<number>;
  out: LocMap;
}

function walkScope(
  startId: number,
  initialFonts: ReadonlyMap<string, number>,
  pageIndex: number | undefined,
  ctx: PatternScanCtx,
  visited: Set<number>,
): void {
  const stack: Array<{ id: number; fonts: ReadonlyMap<string, number> }> = [
    { id: startId, fonts: initialFonts },
  ];
  while (stack.length > 0) {
    const item = stack.pop();
    if (!item || visited.has(item.id)) continue;
    visited.add(item.id);
    const entry = ctx.map.get(item.id);
    if (!entry) continue;
    const fonts = extendFontMap(item.fonts, entry.dict, ctx.map);
    if (isTilingPattern(entry)) {
      ctx.seenPatterns.add(item.id);
      if (patternMatches(entry, fonts, ctx.registry, ctx.terms)) {
        addLoc(ctx.out, "pattern", pageIndex);
      }
    }
    pushChildResources(entry.dict, fonts, ctx.map, visited, stack);
  }
}

function scanPageApPatterns(
  pageId: number,
  pageFonts: ReadonlyMap<string, number>,
  pageI: number,
  ctx: PatternScanCtx,
  visited: Set<number>,
): void {
  const annotsRaw = getVal(ctx.map.get(pageId)?.dict ?? "", "/Annots");
  if (!annotsRaw) return;
  for (const aid of parseRefs(resolveDict(annotsRaw, ctx.map))) {
    const ad = ctx.map.get(aid)?.dict;
    if (!ad) continue;
    for (const apId of collectApIds(ad, ctx.map)) {
      walkScope(apId, pageFonts, pageI, ctx, visited);
    }
  }
}

/** TypeScript fallback scanner for reachable `/PatternType 1` streams with CMap & filters (#3991, #4039). */
export function scanRemainingPatterns(
  pages: readonly number[],
  map: ReadonlyMap<number, EntryMapItem>,
  terms: readonly string[],
  out: LocMap,
): void {
  const dicts = new Map<number, string>();
  const streams = new Map<number, Uint8Array>();
  for (const [id, entry] of map) {
    dicts.set(id, entry.dict);
    if (entry.stream) streams.set(id, entry.stream);
  }
  const registry = buildFontRegistry(dicts, streams, []);
  const emptyFonts = new Map<string, number>();
  const ctx: PatternScanCtx = { map, registry, terms, seenPatterns: new Set<number>(), out };
  for (let pageI = 0; pageI < pages.length; pageI++) {
    const pageId = pages[pageI];
    if (pageId === undefined) continue;
    const pageFonts = extendFontMap(emptyFonts, map.get(pageId)?.dict ?? "", map);
    const visited = new Set<number>();
    walkScope(pageId, emptyFonts, pageI, ctx, visited);
    scanPageApPatterns(pageId, pageFonts, pageI, ctx, visited);
  }
  for (const [id, entry] of map) {
    if (ctx.seenPatterns.has(id) || !isTilingPattern(entry)) continue;
    const localFonts = extendFontMap(emptyFonts, entry.dict, map);
    if (patternMatches(entry, localFonts, registry, terms)) addLoc(out, "pattern");
  }
}
