import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import { zlibDeflateSync } from "../pdf-flate.js";
import { zlibInflateSync } from "../pdf-flate-inflate.js";
import { type ParsedIndirectObject, splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  decodePdfMetadataString,
  encodePdfUnicodeString,
  scrubRedactedTokensFromText,
  scrubXmpXmlText,
} from "./pdf-redact-text-scrub.js";

const MAX_XMP_INFLATE_BYTES = 16 * 1024 * 1024;
const SKIP_INFO_KEYS = new Set(["/CreationDate", "/ModDate", "/Trapped"]);
const OUTLINE_KEYS = new Set(["/First", "/Last", "/Next", "/Prev", "/Parent", "/Kids"]);
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });
const UTF8_ENCODER = new TextEncoder();
const UTF16BE_DECODER = new TextDecoder("utf-16be", { fatal: false });
const UTF16LE_DECODER = new TextDecoder("utf-16le", { fatal: false });

export interface MetadataScrubCounters {
  scrubbedThumbCount: number;
  scrubbedPieceInfoCount: number;
  scrubbedAltCount: number;
  changed: boolean;
}

export function parseMetadataRefNum(raw: string | undefined): number {
  const m = /^\s*(\d+)\s+\d+\s+R\s*$/.exec(raw ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : 0;
}

function collectOutlineChildRefs(dict: string): number[] {
  const out: number[] = [];
  for (const e of scanPdfDictEntries(dict)) {
    if (!OUTLINE_KEYS.has(e.decodedKey)) continue;
    for (const m of dict.slice(e.valueStart, e.valueEnd).matchAll(/(\d+)\s+\d+\s+R\b/g)) {
      const next = Number.parseInt(m[1] ?? "0", 10);
      if (next > 0) out.push(next);
    }
  }
  return out;
}

function walkOutlineIds(dicts: ReadonlyMap<number, string>, catalog: string): Set<number> {
  const outlineIds = new Set<number>();
  const entry = scanPdfDictEntries(catalog).find((e) => e.decodedKey === "/Outlines");
  const root = entry ? parseMetadataRefNum(catalog.slice(entry.valueStart, entry.valueEnd)) : 0;
  const queue = root > 0 ? [root] : [];
  while (queue.length > 0) {
    const id = queue.pop();
    if (id === undefined || outlineIds.has(id)) continue;
    outlineIds.add(id);
    for (const next of collectOutlineChildRefs(dicts.get(id) ?? "")) {
      if (!outlineIds.has(next)) queue.push(next);
    }
  }
  return outlineIds;
}

/** Collects `/Outlines` bookmark IDs, XMP `/Metadata` stream IDs, and indirect reference counts. */
export function collectMetadataSets(
  objects: readonly ParsedIndirectObject[],
  rootObjNum: number,
  infoObjNum: number,
): { outlineIds: Set<number>; xmpIds: Set<number>; refCounts: Map<number, number> } {
  const dicts = new Map<number, string>();
  const refCounts = new Map<number, number>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    dicts.set(obj.objectNumber, dict);
    for (const m of dict.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
      const id = Number.parseInt(m[1] ?? "0", 10);
      refCounts.set(id, (refCounts.get(id) ?? 0) + 1);
    }
  }
  const catalog = dicts.get(rootObjNum) ?? "";
  const outlineIds = walkOutlineIds(dicts, catalog);
  const xmpIds = new Set<number>();
  const metaEntry = scanPdfDictEntries(catalog).find((e) => e.decodedKey === "/Metadata");
  const metaRef = metaEntry
    ? parseMetadataRefNum(catalog.slice(metaEntry.valueStart, metaEntry.valueEnd))
    : 0;
  if (metaRef > 0) xmpIds.add(metaRef);
  for (const [id, d] of dicts) {
    if (id !== infoObjNum && /\/Type\s*\/Metadata\b/.test(d) && /\/Subtype\s*\/XML\b/.test(d)) {
      xmpIds.add(id);
    }
    if (/\/Title\s*[<(]/.test(d) && /\/(?:Parent|Next|Prev|Dest)\b/.test(d)) {
      outlineIds.add(id);
    }
  }
  return { outlineIds, xmpIds, refCounts };
}

/** Scrubs matching redacted tokens from `/Info` entries or `/Outlines /Title` fields (#3957). */
export function scrubDictStringFields(
  dict: string,
  tokens: readonly string[],
  label: string,
  onlyKey: string | null,
  rawById: ReadonlyMap<number, string>,
  refCounts: ReadonlyMap<number, number>,
  blankObjIds: Set<number>,
  warnings: string[],
  counters: MetadataScrubCounters,
): string {
  const entries = scanPdfDictEntries(dict);
  let out = dict;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e || (onlyKey && e.decodedKey !== onlyKey) || SKIP_INFO_KEYS.has(e.decodedKey)) continue;
    const rawVal = out.slice(e.valueStart, e.valueEnd).trim();
    const refId = parseMetadataRefNum(rawVal);
    const strVal = refId > 0 ? (rawById.get(refId) ?? "") : rawVal;
    if (!/^(?:\([\s\S]*\)|<[0-9A-Fa-f\s]*>)$/.test(strVal.trim())) continue;
    const res = scrubRedactedTokensFromText(decodePdfMetadataString(strVal), tokens);
    if (res.matchedTokens.length === 0) continue;
    out = out.slice(0, e.valueStart) + encodePdfUnicodeString(res.text) + out.slice(e.valueEnd);
    if (refId > 0 && (refCounts.get(refId) ?? 0) <= 1) blankObjIds.add(refId);
    counters.changed = true;
    warnings.push(`Scrubbed redacted text "${res.matchedTokens[0]}" from PDF ${label}.`);
  }
  return out;
}

export function stripOutlineActionIfMatching(
  dict: string,
  tokens: readonly string[],
  rawById: ReadonlyMap<number, string>,
  warnings: string[],
  counters: MetadataScrubCounters,
): string {
  const aEntry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/A");
  if (!aEntry) return dict;
  const aRaw = dict.slice(aEntry.valueStart, aEntry.valueEnd);
  const aText =
    parseMetadataRefNum(aRaw) > 0 ? (rawById.get(parseMetadataRefNum(aRaw)) ?? "") : aRaw;
  const hit =
    scrubRedactedTokensFromText(decodePdfMetadataString(aText), tokens).matchedTokens.length > 0 ||
    tokens.some((t) => t.length >= 2 && aText.includes(t));
  if (!hit) return dict;
  counters.changed = true;
  warnings.push("Scrubbed matching action from PDF bookmarks (/Outlines).");
  return stripBalancedPdfDictEntry(dict, "/A").text;
}

function decodeXmpBytes(raw: Uint8Array): string {
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    return UTF16BE_DECODER.decode(raw.subarray(2));
  }
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) {
    return UTF16LE_DECODER.decode(raw.subarray(2));
  }
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    return UTF8_DECODER.decode(raw.subarray(3));
  }
  return UTF8_DECODER.decode(raw);
}

/** Scrubs matching redacted tokens from plain or `/FlateDecode` XMP `/Metadata` streams (#3957). */
export function scrubXmpStream(
  dict: string,
  streamData: Uint8Array,
  tokens: readonly string[],
  warnings: string[],
  counters: MetadataScrubCounters,
): Uint8Array {
  const filterEntry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Filter");
  const filterVal = filterEntry
    ? dict.slice(filterEntry.valueStart, filterEntry.valueEnd).trim()
    : "";
  const isPlain = !filterVal;
  const isFlate = filterVal === "/FlateDecode" || filterVal === "[/FlateDecode]";
  if (!isPlain && !isFlate) return streamData;
  const inflated = isFlate ? zlibInflateSync(streamData, MAX_XMP_INFLATE_BYTES) : streamData;
  if (!inflated) return streamData;
  const res = scrubXmpXmlText(decodeXmpBytes(inflated), tokens);
  if (res.matchedTokens.length === 0) return streamData;
  counters.changed = true;
  warnings.push(`Scrubbed redacted text "${res.matchedTokens[0]}" from PDF XMP /Metadata.`);
  const encoded = UTF8_ENCODER.encode(res.xml);
  return isFlate ? zlibDeflateSync(encoded) : encoded;
}
