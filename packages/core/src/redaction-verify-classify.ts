import {
  getPdfDictName,
  getPdfDictRef,
  getPdfDictValue,
  hasTopLevelPdfDictKey,
} from "./pdf-dict-read.js";
import { scanPdfDictEntries } from "./pdf-dict-strip.js";
import type { ParsedIndirectObject } from "./pdf-object-parser.js";
import { decodeRawLatin1, decodeTrailerTail } from "./pdf-raw-latin1.js";
import { extractPdfVerificationText } from "./redaction-verify-stream.js";

export interface NonBodyLeak {
  term: string;
  location: string;
  objectNumber?: number;
}

export interface NonBodyUninspected {
  location: string;
  objectNumber: number;
  reason: string;
}

export interface ClassifiedIntegrityResult {
  bodyLeakedTerms: string[];
  bodyUninspectedStreams: number;
  nonBodyLeaks: NonBodyLeak[];
  nonBodyUninspected: NonBodyUninspected[];
}

function parseRefNum(raw: string | undefined): number {
  const m = /(\d+)\s+\d+\s+R\b/.exec(raw ?? "");
  return m?.[1] ? Number.parseInt(m[1], 10) : 0;
}

function parseAllRefs(raw: string): number[] {
  return [...raw.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number.parseInt(m[1], 10));
}

function collectGraph(
  seedIds: readonly number[],
  dicts: ReadonlyMap<number, string>,
  keys: readonly string[],
): Set<number> {
  const out = new Set<number>();
  const queue = seedIds.filter((id) => id > 0);
  while (queue.length > 0) {
    const id = queue.pop();
    if (id === undefined || out.has(id)) continue;
    out.add(id);
    const dict = dicts.get(id);
    if (!dict) continue;
    for (const entry of scanPdfDictEntries(dict)) {
      if (!keys.includes(entry.decodedKey)) continue;
      for (const next of parseAllRefs(dict.slice(entry.valueStart, entry.valueEnd))) {
        if (!out.has(next)) queue.push(next);
      }
    }
  }
  return out;
}

function readTrailerRefs(
  pdfBytes: Uint8Array,
  dicts: ReadonlyMap<number, string>,
): { rootObjNum: number; infoObjNum: number } {
  const tail = decodeTrailerTail(pdfBytes);
  let rootObjNum = getPdfDictRef(tail, "/Root") ?? 0;
  let infoObjNum = getPdfDictRef(tail, "/Info") ?? 0;
  for (const dict of dicts.values()) {
    if (getPdfDictName(dict, "/Type") !== "/XRef") continue;
    if (!rootObjNum) rootObjNum = getPdfDictRef(dict, "/Root") ?? 0;
    if (!infoObjNum) infoObjNum = getPdfDictRef(dict, "/Info") ?? 0;
  }
  return { rootObjNum, infoObjNum };
}

const ANNOT_SUBTYPES = new Set([
  "/Link",
  "/Text",
  "/FreeText",
  "/Widget",
  "/Popup",
  "/Highlight",
  "/Underline",
  "/Squiggly",
  "/StrikeOut",
  "/Stamp",
  "/Caret",
  "/Ink",
  "/Square",
  "/Circle",
  "/Line",
  "/Polygon",
  "/PolyLine",
  "/FileAttachment",
  "/Sound",
  "/Movie",
  "/Screen",
  "/Watermark",
  "/3D",
  "/Redact",
]);

function classifyFallbackLocation(dict: string): string | null {
  const type = getPdfDictName(dict, "/Type");
  const sub = getPdfDictName(dict, "/Subtype");
  if (type === "/Metadata" && sub === "/XML") return "XMP /Metadata";
  if (
    type === "/StructTreeRoot" ||
    type === "/StructElem" ||
    type === "/OBJR" ||
    type === "/ParentTree"
  ) {
    return "structure tree (/StructTreeRoot)";
  }
  if (type === "/Annot") return "annotations (/Annots)";
  if (type === "/Filespec" || type === "/EmbeddedFile") return "embedded files (/Names)";
  if (sub && ANNOT_SUBTYPES.has(sub)) return "annotations (/Annots)";
  const title = getPdfDictValue(dict, "/Title");
  const hasOutlineLink =
    hasTopLevelPdfDictKey(dict, "/Parent") ||
    hasTopLevelPdfDictKey(dict, "/Next") ||
    hasTopLevelPdfDictKey(dict, "/Prev") ||
    hasTopLevelPdfDictKey(dict, "/Dest");
  if (title && (title.startsWith("(") || title.startsWith("<")) && hasOutlineLink) {
    return "bookmarks (/Outlines)";
  }
  return null;
}

function collectInlineOrRefSeeds(dict: string, key: string, walkKeys: readonly string[]): number[] {
  const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === key);
  if (!entry) return [];
  const raw = dict.slice(entry.valueStart, entry.valueEnd).trim();
  const ref = parseRefNum(raw);
  if (ref > 0 && /^\d+\s+\d+\s+R$/.test(raw)) return [ref];
  const seeds: number[] = [];
  for (const sub of scanPdfDictEntries(raw)) {
    if (walkKeys.includes(sub.decodedKey)) {
      seeds.push(...parseAllRefs(raw.slice(sub.valueStart, sub.valueEnd)));
    }
  }
  return seeds;
}

function assignGraphLocation(
  locations: Map<number, string>,
  seeds: readonly number[],
  dicts: ReadonlyMap<number, string>,
  keys: readonly string[],
  label: string,
): void {
  for (const id of collectGraph(seeds, dicts, keys)) locations.set(id, label);
}

function assignPageAnnots(
  locations: Map<number, string>,
  dicts: ReadonlyMap<number, string>,
): void {
  const seeds: number[] = [];
  for (const dict of dicts.values()) {
    if (getPdfDictName(dict, "/Type") !== "/Page") continue;
    const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Annots");
    if (entry) seeds.push(...parseAllRefs(dict.slice(entry.valueStart, entry.valueEnd)));
  }
  const walk = ["/Popup", "/IRT", "/AP", "/N", "/R", "/D", "/A", "/AA", "/FS", "/EF"];
  for (const id of collectGraph(seeds, dicts, walk)) {
    if (!locations.has(id)) locations.set(id, "annotations (/Annots)");
  }
}

function buildLocationMap(
  pdfBytes: Uint8Array,
  objects: readonly ParsedIndirectObject[],
): Map<number, string> {
  const dicts = new Map<number, string>();
  for (const obj of objects) dicts.set(obj.objectNumber, decodeRawLatin1(obj.bodyBytes));
  const { rootObjNum, infoObjNum } = readTrailerRefs(pdfBytes, dicts);
  const catalog = dicts.get(rootObjNum) ?? "";
  const locations = new Map<number, string>();

  if (infoObjNum > 0) locations.set(infoObjNum, "document /Info");
  const catMeta = getPdfDictRef(catalog, "/Metadata") ?? 0;
  if (catMeta > 0) locations.set(catMeta, "XMP /Metadata");
  const specs: Array<[string, string[], string]> = [
    ["/Outlines", ["/First", "/Last", "/Next", "/Prev", "/Kids", "/A"], "bookmarks (/Outlines)"],
    [
      "/StructTreeRoot",
      ["/K", "/ParentTree", "/Kids", "/Nums"],
      "structure tree (/StructTreeRoot)",
    ],
    ["/AcroForm", ["/Fields", "/Kids", "/AP", "/V", "/DV", "/A", "/AA"], "form fields (/AcroForm)"],
    [
      "/Names",
      ["/EmbeddedFiles", "/Names", "/Kids", "/EF", "/F", "/UF", "/DOS", "/Mac", "/Unix"],
      "embedded files (/Names)",
    ],
    ["/AF", ["/EF", "/F", "/UF", "/DOS", "/Mac", "/Unix"], "embedded files (/Names)"],
  ];
  for (const [key, walk, label] of specs) {
    assignGraphLocation(locations, collectInlineOrRefSeeds(catalog, key, walk), dicts, walk, label);
  }
  assignPageAnnots(locations, dicts);
  for (const [id, dict] of dicts) {
    if (locations.has(id)) continue;
    const fallback = classifyFallbackLocation(dict);
    if (fallback) locations.set(id, fallback);
  }
  return locations;
}

/**
 * Attributes leaked terms and uninspected streams separately to page-body vs non-body
 * PDF locations (`/Info`, XMP `/Metadata`, `/Outlines`, `/StructTreeRoot`, `/Annots`,
 * `/AcroForm`, `/Names`) so Type 3 pages only rasterize on body leaks (#3957).
 */
export function classifyIntegrityByLocation(
  pdfBytes: Uint8Array,
  objects: readonly ParsedIndirectObject[],
  redactedTerms: readonly string[],
): ClassifiedIntegrityResult {
  const cleanTerms = [...new Set(redactedTerms.map((t) => t.trim()).filter(Boolean))];
  const locationMap = buildLocationMap(pdfBytes, objects);
  const bodyLeakedSet = new Set<string>();
  const nonBodyLeaks: NonBodyLeak[] = [];
  const nonBodyUninspected: NonBodyUninspected[] = [];
  let bodyUninspectedStreams = 0;

  for (const obj of objects) {
    const location = locationMap.get(obj.objectNumber);
    const extracted = extractPdfVerificationText([obj]);
    if (extracted.uninspectedStreams > 0) {
      if (location) {
        nonBodyUninspected.push({
          location,
          objectNumber: obj.objectNumber,
          reason: extracted.unverifiedReasons[0] ?? "Stream could not be inspected.",
        });
      } else {
        bodyUninspectedStreams += extracted.uninspectedStreams;
      }
    }
    if (cleanTerms.length === 0) continue;
    const raw = decodeRawLatin1(obj.bodyBytes);
    const hay = [raw, ...extracted.corpus];
    for (const term of cleanTerms) {
      if (!hay.some((chunk) => chunk.includes(term))) continue;
      if (location) {
        nonBodyLeaks.push({ term, location, objectNumber: obj.objectNumber });
      } else {
        bodyLeakedSet.add(term);
      }
    }
  }

  return {
    bodyLeakedTerms: [...bodyLeakedSet],
    bodyUninspectedStreams,
    nonBodyLeaks,
    nonBodyUninspected,
  };
}
