import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { type ParsedIndirectObject, splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { decodePdfMetadataString, scrubRedactedTokensFromText } from "./pdf-redact-text-scrub.js";

const OUTLINE_KEYS = new Set(["/First", "/Last", "/Next", "/Prev", "/Parent", "/Kids"]);
const PDF_STRING_TOKEN_RE = /^(?:\([\s\S]*\)|<[0-9A-Fa-f\s]*>)$/;

export const CLEARED_INFO_WARNING = "Cleared PDF document /Info metadata during redaction.";
export const CLEARED_XMP_WARNING = "Cleared PDF XMP /Metadata streams during redaction.";
export const PRESERVED_METADATA_WARNING =
  "Document metadata (/Info, XMP /Metadata) was preserved and may still contain redacted information.";
export const BOOKMARK_REMAINING_WARNING =
  "Redacted information may remain in PDF bookmarks (/Outlines).";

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

function collectMetadataRefsRecursive(dict: string, out: Set<number>): void {
  for (const e of scanPdfDictEntries(dict)) {
    const val = dict.slice(e.valueStart, e.valueEnd).trim();
    if (e.decodedKey === "/Metadata") {
      for (const m of val.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
        const id = Number.parseInt(m[1] ?? "0", 10);
        if (id > 0) out.add(id);
      }
    } else if (val.startsWith("<<") && val.endsWith(">>")) {
      collectMetadataRefsRecursive(val, out);
    }
  }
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
  for (const [id, d] of dicts) {
    if (id === infoObjNum) continue;
    collectMetadataRefsRecursive(d, xmpIds);
    if (/\/Type\s*\/Metadata\b/.test(d)) {
      xmpIds.add(id);
    }
    if (/\/Title\s*[<(]/.test(d) && /\/(?:Parent|Next|Prev|Dest)\b/.test(d)) {
      outlineIds.add(id);
    }
  }
  xmpIds.delete(infoObjNum);
  return { outlineIds, xmpIds, refCounts };
}

/** Collects single-ref indirect string object IDs owned by `/Info` before clearing it (#3965). */
export function collectInfoBlankIds(
  dict: string,
  rawById: ReadonlyMap<number, string>,
  refCounts: ReadonlyMap<number, number>,
  blankObjIds: Set<number>,
): void {
  for (const e of scanPdfDictEntries(dict)) {
    const rawVal = dict.slice(e.valueStart, e.valueEnd);
    for (const m of rawVal.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
      const id = Number.parseInt(m[1] ?? "0", 10);
      if (
        id > 0 &&
        (refCounts.get(id) ?? 0) <= 1 &&
        PDF_STRING_TOKEN_RE.test(rawById.get(id) ?? "")
      ) {
        blankObjIds.add(id);
      }
    }
  }
}

/** Non-mutating check whether a bookmark dict's `/Title` or `/A` matches redacted tokens (#3965). */
export function outlineMatchesTokens(
  dict: string,
  tokens: readonly string[],
  rawById: ReadonlyMap<number, string>,
): boolean {
  const entries = scanPdfDictEntries(dict);
  const titleEntry = entries.find((e) => e.decodedKey === "/Title");
  if (titleEntry) {
    const rawVal = dict.slice(titleEntry.valueStart, titleEntry.valueEnd).trim();
    const refId = parseMetadataRefNum(rawVal);
    const strVal = refId > 0 ? (rawById.get(refId) ?? "") : rawVal;
    if (
      PDF_STRING_TOKEN_RE.test(strVal.trim()) &&
      scrubRedactedTokensFromText(decodePdfMetadataString(strVal), tokens).matchedTokens.length > 0
    ) {
      return true;
    }
  }
  const aEntry = entries.find((e) => e.decodedKey === "/A");
  if (aEntry) {
    const aRaw = dict.slice(aEntry.valueStart, aEntry.valueEnd);
    const refId = parseMetadataRefNum(aRaw);
    const aText = refId > 0 ? (rawById.get(refId) ?? "") : aRaw;
    if (
      scrubRedactedTokensFromText(decodePdfMetadataString(aText), tokens).matchedTokens.length >
        0 ||
      tokens.some((t) => t.length >= 2 && aText.includes(t))
    ) {
      return true;
    }
  }
  return false;
}
