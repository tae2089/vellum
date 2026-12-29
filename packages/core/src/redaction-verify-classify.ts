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
  let rootObjNum = parseRefNum(/\/Root\s+(\d+\s+\d+\s+R)\b/.exec(tail)?.[1]);
  let infoObjNum = parseRefNum(/\/Info\s+(\d+\s+\d+\s+R)\b/.exec(tail)?.[1]);
  for (const dict of dicts.values()) {
    if (!/\/Type\s*\/XRef\b/.test(dict)) continue;
    if (!rootObjNum) rootObjNum = parseRefNum(/\/Root\s+(\d+\s+\d+\s+R)\b/.exec(dict)?.[1]);
    if (!infoObjNum) infoObjNum = parseRefNum(/\/Info\s+(\d+\s+\d+\s+R)\b/.exec(dict)?.[1]);
  }
  return { rootObjNum, infoObjNum };
}

function classifyFallbackLocation(dict: string): string | null {
  if (/\/Type\s*\/Metadata\b/.test(dict) && /\/Subtype\s*\/XML\b/.test(dict)) {
    return "XMP /Metadata";
  }
  if (/\/Type\s*\/(?:StructTreeRoot|StructElem|OBJR|ParentTree)\b/.test(dict)) {
    return "structure tree (/StructTreeRoot)";
  }
  if (/\/Type\s*\/Annot\b/.test(dict)) return "annotations (/Annots)";
  if (/\/Type\s*\/Filespec\b/.test(dict)) return "embedded files (/Names)";
  if (/\/Title\s*[<(]/.test(dict) && /\/(?:Parent|Next|Prev|Dest)\b/.test(dict)) {
    return "bookmarks (/Outlines)";
  }
  return null;
}

function assignGraphLocation(
  locations: Map<number, string>,
  rootId: number,
  dicts: ReadonlyMap<number, string>,
  keys: readonly string[],
  label: string,
): void {
  for (const id of collectGraph([rootId], dicts, keys)) locations.set(id, label);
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
  const catMeta = parseRefNum(/\/Metadata\s+(\d+\s+\d+\s+R)\b/.exec(catalog)?.[1]);
  if (catMeta > 0) locations.set(catMeta, "XMP /Metadata");
  assignGraphLocation(
    locations,
    parseRefNum(/\/Outlines\s+(\d+\s+\d+\s+R)\b/.exec(catalog)?.[1]),
    dicts,
    ["/First", "/Last", "/Next", "/Prev", "/Kids", "/A"],
    "bookmarks (/Outlines)",
  );
  assignGraphLocation(
    locations,
    parseRefNum(/\/StructTreeRoot\s+(\d+\s+\d+\s+R)\b/.exec(catalog)?.[1]),
    dicts,
    ["/K", "/ParentTree", "/Kids", "/Nums"],
    "structure tree (/StructTreeRoot)",
  );
  assignGraphLocation(
    locations,
    parseRefNum(/\/AcroForm\s+(\d+\s+\d+\s+R)\b/.exec(catalog)?.[1]),
    dicts,
    ["/Fields", "/Kids"],
    "form fields (/AcroForm)",
  );
  assignGraphLocation(
    locations,
    parseRefNum(/\/Names\s+(\d+\s+\d+\s+R)\b/.exec(catalog)?.[1]),
    dicts,
    ["/EmbeddedFiles", "/Names", "/Kids", "/EF"],
    "embedded files (/Names)",
  );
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
