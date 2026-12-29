import type { RedactionRemainingLocation } from "../annotation-types.js";
import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { zlibInflateSync } from "../pdf-flate-inflate.js";
import { type ParsedIndirectObject, splitObjectStream } from "../pdf-object-parser.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { scanRemainingPatterns } from "./pdf-redact-pattern-scan.js";
import {
  addLoc,
  decodeDictKeys,
  type EntryMapItem,
  extractRemainingQueryTerms,
  formatRemainingLocationWarnings,
  getVal,
  type LocMap,
  parseRef,
  parseRefs,
  resolveDict,
  scanRemainingStoreAnnotations,
  sortAndDedupeRemainingLocations,
  textMatchesQueryTerms,
} from "./pdf-redact-remaining-terms.js";
import { unpackPdfForRedactionScrub } from "./pdf-redact-unpack.js";

export {
  extractRemainingQueryTerms,
  formatRemainingLocationWarnings,
  scanRemainingStoreAnnotations,
  sortAndDedupeRemainingLocations,
  textMatchesQueryTerms,
};

const MAX_ATT_INFLATE_BYTES = 8 * 1024 * 1024;
const UTF8_DEC = new TextDecoder("utf-8", { fatal: false });
const UTF16BE_DEC = new TextDecoder("utf-16be", { fatal: false });
const UTF16LE_DEC = new TextDecoder("utf-16le", { fatal: false });
const NOTE_KEYS = ["/Contents", "/RC", "/Subj", "/T"] as const;

function extractWidgetText(
  dict: string,
  map: ReadonlyMap<number, EntryMapItem>,
  vis: Set<number>,
): string {
  let text = decodeDictKeys(dict, ["/V", "/DV", "/TU", "/TM", "/Contents", "/RC"], map);
  const parentId = parseRef(getVal(dict, "/Parent"));
  if (parentId > 0 && !vis.has(parentId)) {
    vis.add(parentId);
    const p = map.get(parentId);
    if (p) text += ` ${extractWidgetText(p.dict, map, vis)}`;
  }
  return text;
}

function inspectAttStream(entry: EntryMapItem, terms: readonly string[]): boolean {
  if (!entry.stream) return false;
  const filter = getVal(entry.dict, "/Filter");
  let decoded: Uint8Array | null = null;
  if (!filter) decoded = entry.stream;
  else if (
    filter === "/FlateDecode" ||
    filter === "[/FlateDecode]" ||
    filter === "/Fl" ||
    filter === "[/Fl]"
  ) {
    decoded = zlibInflateSync(entry.stream, MAX_ATT_INFLATE_BYTES);
    if (!decoded) return true;
  } else return true;
  if (decoded.length >= 2 && decoded[0] === 0xfe && decoded[1] === 0xff) {
    return textMatchesQueryTerms(UTF16BE_DEC.decode(decoded.subarray(2)), terms);
  }
  if (decoded.length >= 2 && decoded[0] === 0xff && decoded[1] === 0xfe) {
    return textMatchesQueryTerms(UTF16LE_DEC.decode(decoded.subarray(2)), terms);
  }
  if (decoded.includes(0)) return true;
  return textMatchesQueryTerms(UTF8_DEC.decode(decoded), terms);
}

function filespecHit(
  dict: string,
  map: ReadonlyMap<number, EntryMapItem>,
  terms: readonly string[],
  seenAtt: Set<number>,
): boolean {
  if (
    textMatchesQueryTerms(decodeDictKeys(dict, ["/F", "/UF", "/DOS", "/Mac", "/Unix"], map), terms)
  ) {
    return true;
  }
  const efRaw = getVal(dict, "/EF");
  if (!efRaw) return false;
  const efDict = resolveDict(efRaw, map);
  for (const e of scanPdfDictEntries(efDict)) {
    const id = parseRef(efDict.slice(e.valueStart, e.valueEnd));
    const stm = id > 0 ? map.get(id) : undefined;
    if (!stm) continue;
    seenAtt.add(id);
    if (inspectAttStream(stm, terms)) return true;
  }
  return false;
}

function collectPages(map: ReadonlyMap<number, EntryMapItem>, rootId: number): number[] {
  const pages: number[] = [];
  const seen = new Set<number>();
  const pagesRoot = parseRef(getVal(map.get(rootId)?.dict ?? "", "/Pages"));
  const stack = pagesRoot > 0 ? [pagesRoot] : [];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const dict = map.get(id)?.dict ?? "";
    if (/\/Type\s*\/Page\b/.test(dict) && !/\/Type\s*\/Pages\b/.test(dict)) {
      pages.push(id);
      continue;
    }
    const kids = getVal(dict, "/Kids");
    if (kids) stack.push(...parseRefs(kids).reverse());
  }
  return pages;
}

function buildEntryMap(objects: readonly ParsedIndirectObject[]): Map<number, EntryMapItem> {
  const map = new Map<number, EntryMapItem>();
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    map.set(obj.objectNumber, {
      dict: decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
      stream: sp ? obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd) : null,
    });
  }
  return map;
}

function scanSinglePageAnnot(
  aid: number,
  pIndex: number,
  map: ReadonlyMap<number, EntryMapItem>,
  terms: readonly string[],
  out: LocMap,
  seenWidgets: Set<number>,
  seenAtt: Set<number>,
): void {
  const d = map.get(aid)?.dict;
  if (!d) return;
  const sub = getVal(d, "/Subtype");
  if (sub === "/Link") {
    if (textMatchesQueryTerms(decodeDictKeys(d, ["/A", "/Contents", "/TU"], map), terms))
      addLoc(out, "link", pIndex);
    return;
  }
  if (sub === "/Widget") {
    seenWidgets.add(aid);
    if (textMatchesQueryTerms(extractWidgetText(d, map, new Set([aid])), terms))
      addLoc(out, "field", pIndex);
    return;
  }
  if (sub === "/FileAttachment") {
    let hit = textMatchesQueryTerms(decodeDictKeys(d, ["/Contents", "/T", "/Subj"], map), terms);
    const fsRaw = getVal(d, "/FS");
    if (fsRaw) {
      const fsId = parseRef(fsRaw);
      if (fsId > 0) seenAtt.add(fsId);
      hit ||= filespecHit(resolveDict(fsRaw, map), map, terms, seenAtt);
    }
    if (hit) addLoc(out, "attachment", pIndex);
    return;
  }
  let noteTxt = decodeDictKeys(d, NOTE_KEYS, map);
  const popupId = parseRef(getVal(d, "/Popup"));
  const popupDict = popupId > 0 ? map.get(popupId)?.dict : undefined;
  if (popupDict) noteTxt += ` ${decodeDictKeys(popupDict, NOTE_KEYS, map)}`;
  if (textMatchesQueryTerms(noteTxt, terms)) addLoc(out, "note", pIndex);
}

function scanPageAnnots(
  pages: readonly number[],
  map: ReadonlyMap<number, EntryMapItem>,
  terms: readonly string[],
  out: LocMap,
  seenWidgets: Set<number>,
  seenAtt: Set<number>,
): void {
  pages.forEach((pid, pIndex) => {
    const annotsRaw = getVal(map.get(pid)?.dict ?? "", "/Annots");
    if (!annotsRaw) return;
    for (const aid of parseRefs(resolveDict(annotsRaw, map))) {
      scanSinglePageAnnot(aid, pIndex, map, terms, out, seenWidgets, seenAtt);
    }
  });
}

function scanUnattachedFields(
  catalog: string,
  map: ReadonlyMap<number, EntryMapItem>,
  terms: readonly string[],
  seenWidgets: ReadonlySet<number>,
  out: LocMap,
): void {
  const afRaw = getVal(catalog, "/AcroForm");
  const fieldsRaw = afRaw ? getVal(resolveDict(afRaw, map), "/Fields") : undefined;
  const stack = fieldsRaw ? parseRefs(fieldsRaw) : [];
  const vis = new Set<number>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || vis.has(id)) continue;
    vis.add(id);
    const d = map.get(id)?.dict;
    if (!d) continue;
    const kids = getVal(d, "/Kids");
    if (kids) {
      const kidRefs = parseRefs(kids);
      if (kidRefs.length > 0) {
        stack.push(...kidRefs);
        continue;
      }
    }
    if (
      !seenWidgets.has(id) &&
      textMatchesQueryTerms(extractWidgetText(d, map, new Set([id])), terms)
    ) {
      addLoc(out, "field");
    }
  }
}

function resolveBookmarkPage(
  dict: string,
  map: ReadonlyMap<number, EntryMapItem>,
  pageIdx: ReadonlyMap<number, number>,
): number | undefined {
  const aRaw = getVal(dict, "/A");
  const aDict = aRaw ? resolveDict(aRaw, map) : "";
  const dest =
    getVal(dict, "/Dest") ?? (getVal(aDict, "/S") === "/GoTo" ? getVal(aDict, "/D") : undefined);
  return dest
    ? parseRefs(dest)
        .map((r) => pageIdx.get(r))
        .find((n) => n !== undefined)
    : undefined;
}

function scanBookmarks(
  catalog: string,
  map: ReadonlyMap<number, EntryMapItem>,
  pageIdx: ReadonlyMap<number, number>,
  terms: readonly string[],
  out: LocMap,
): void {
  const root = parseRef(getVal(catalog, "/Outlines"));
  const stack = root > 0 ? [root] : [];
  const vis = new Set<number>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || vis.has(id)) continue;
    vis.add(id);
    const d = map.get(id)?.dict;
    if (!d) continue;
    for (const k of ["/First", "/Last", "/Next", "/Prev", "/Kids"]) {
      const v = getVal(d, k);
      if (v) stack.push(...parseRefs(v));
    }
    if (textMatchesQueryTerms(decodeDictKeys(d, ["/Title", "/A"], map), terms)) {
      addLoc(out, "bookmark", resolveBookmarkPage(d, map, pageIdx));
    }
  }
}

function scanFallbackAttachments(
  map: ReadonlyMap<number, EntryMapItem>,
  terms: readonly string[],
  seenAtt: Set<number>,
  out: LocMap,
): void {
  for (const [id, entry] of map) {
    if (seenAtt.has(id)) continue;
    const typ = getVal(entry.dict, "/Type");
    if (
      (typ === "/Filespec" && filespecHit(entry.dict, map, terms, seenAtt)) ||
      (typ === "/EmbeddedFile" && inspectAttStream(entry, terms))
    ) {
      addLoc(out, "attachment");
    }
  }
}

function scanAttachments(
  catalog: string,
  map: ReadonlyMap<number, EntryMapItem>,
  terms: readonly string[],
  seenAtt: Set<number>,
  out: LocMap,
): void {
  const namesRaw = getVal(catalog, "/Names");
  const efRaw = namesRaw ? getVal(resolveDict(namesRaw, map), "/EmbeddedFiles") : undefined;
  const stack = [
    ...(efRaw ? parseRefs(resolveDict(efRaw, map)) : []),
    ...(getVal(catalog, "/AF") ? parseRefs(getVal(catalog, "/AF") ?? "") : []),
  ];
  const vis = new Set<number>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || vis.has(id) || seenAtt.has(id)) continue;
    vis.add(id);
    const d = map.get(id)?.dict;
    if (!d) continue;
    for (const k of ["/Names", "/Kids"]) {
      const v = getVal(d, k);
      if (v) stack.push(...parseRefs(v));
    }
    if (getVal(d, "/EF") && filespecHit(d, map, terms, seenAtt)) addLoc(out, "attachment");
  }
  scanFallbackAttachments(map, terms, seenAtt, out);
}

/** TypeScript fallback remaining-location scanner matching Rust `remaining_scan.rs` (#3966). */
export function scanRemainingPdfLocations(
  pdfBytes: Uint8Array,
  rawTokens: readonly string[],
  excludeTerms: readonly string[] = [],
): RedactionRemainingLocation[] {
  const terms = extractRemainingQueryTerms(rawTokens, excludeTerms);
  if (terms.length === 0) return [];
  let unpacked: ReturnType<typeof unpackPdfForRedactionScrub>;
  try {
    unpacked = unpackPdfForRedactionScrub(pdfBytes, "remaining-location scan", false);
  } catch {
    return [];
  }
  if (!unpacked.rootObjNum) return [];
  const map = buildEntryMap(unpacked.objects);
  const pages = collectPages(map, unpacked.rootObjNum);
  const pageIdx = new Map(pages.map((id, i) => [id, i]));
  const catalog = map.get(unpacked.rootObjNum)?.dict ?? "";
  const out: LocMap = new Map();
  const seenWidgets = new Set<number>();
  const seenAtt = new Set<number>();
  scanPageAnnots(pages, map, terms, out, seenWidgets, seenAtt);
  scanUnattachedFields(catalog, map, terms, seenWidgets, out);
  scanBookmarks(catalog, map, pageIdx, terms, out);
  scanAttachments(catalog, map, terms, seenAtt, out);
  scanRemainingPatterns(pages, map, terms, out);
  return sortAndDedupeRemainingLocations([...out.values()]);
}
