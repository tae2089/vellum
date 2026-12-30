import {
  getPdfDictInt,
  getPdfDictName,
  getPdfDictRef,
  getPdfDictSubdict,
} from "./pdf-dict-read.js";
import { scanPdfDictEntries } from "./pdf-dict-strip.js";
import { zlibInflateSync } from "./pdf-flate-inflate.js";
import { findDictionaryEnd, skipSpaceOrComments } from "./pdf-object-bounds.js";
import {
  type ParsedIndirectObject,
  splitObjectStream,
  startsWithToken,
} from "./pdf-object-parser.js";
import { stripPdfComments } from "./pdf-page-tree-parse.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import {
  buildFontRegistry,
  collectDictionaryStrings,
  extractStringsAndOperators,
} from "./redaction-verify-text.js";

const MAX_VERIFY_INFLATE_BYTES = 16 * 1024 * 1024;
const STREAM_KEYWORD = encodeRawLatin1("stream");
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });
const UTF16BE_DECODER = new TextDecoder("utf-16be", { fatal: false });
const UTF16LE_DECODER = new TextDecoder("utf-16le", { fatal: false });

export interface StreamExtractionResult {
  corpus: string[];
  unverifiedReasons: string[];
  inspectedStreams: number;
  uninspectedStreams: number;
}

function decodeAsciiHex(data: Uint8Array): Uint8Array | null {
  let hex = "";
  for (let i = 0; i < data.length; i++) {
    const ch = String.fromCharCode(data[i] ?? 0);
    if (ch === ">") break;
    if (/\s/.test(ch)) continue;
    if (!/[0-9A-Fa-f]/.test(ch)) return null;
    hex += ch;
  }
  if (hex.length % 2 === 1) hex += "0";
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function parseFilterList(dict: string): string[] {
  const filterEntry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Filter");
  if (!filterEntry) return [];
  const val = dict.slice(filterEntry.valueStart, filterEntry.valueEnd).trim();
  if (val.startsWith("[")) return val.match(/\/[^\s/<>[\]()%]+/g) ?? [];
  return val.startsWith("/") ? [val] : [];
}

function hasUnsupportedDecodeParms(dict: string): boolean {
  const parms = getPdfDictSubdict(dict, "/DecodeParms");
  const pred = parms ? getPdfDictInt(parms, "/Predictor") : getPdfDictInt(dict, "/Predictor");
  return pred !== undefined && pred > 1;
}

function applySingleFilter(
  data: Uint8Array,
  filter: string,
  dict: string,
): { ok: true; bytes: Uint8Array } | { ok: false; reason: string } {
  if (filter === "/ASCIIHexDecode" || filter === "/AHx") {
    const decoded = decodeAsciiHex(data);
    return decoded
      ? { ok: true, bytes: decoded }
      : { ok: false, reason: "Failed to decode /ASCIIHexDecode stream." };
  }
  if (filter === "/FlateDecode" || filter === "/Fl") {
    if (hasUnsupportedDecodeParms(dict)) {
      return {
        ok: false,
        reason: "Stream uses /FlateDecode with non-trivial /Predictor; could not inspect.",
      };
    }
    const inflated = zlibInflateSync(data, MAX_VERIFY_INFLATE_BYTES);
    return inflated
      ? { ok: true, bytes: inflated }
      : { ok: false, reason: "Failed to decompress /FlateDecode stream." };
  }
  return { ok: false, reason: `Unsupported stream filter ${filter}.` };
}

function decodeStreamPayload(
  rawStream: Uint8Array,
  dict: string,
): { ok: true; bytes: Uint8Array } | { ok: false; reason: string } {
  let current = rawStream;
  for (const filter of parseFilterList(dict)) {
    const step = applySingleFilter(current, filter, dict);
    if (!step.ok) return step;
    current = step.bytes;
  }
  return { ok: true, bytes: current };
}

function collectFontResources(
  dict: string,
  dictionaries: ReadonlyMap<number, string>,
): Map<string, number> {
  const result = new Map<string, number>();
  const resRef = getPdfDictRef(dict, "/Resources");
  const resDict = resRef !== undefined ? (dictionaries.get(resRef) ?? "") : dict;
  const fontRef = getPdfDictRef(resDict, "/Font");
  const fontDict = fontRef !== undefined ? (dictionaries.get(fontRef) ?? "") : resDict;
  for (const m of fontDict.matchAll(/(\/[^\s/<>[\]()%]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    if (m[1] && m[2]) result.set(m[1], Number.parseInt(m[2], 10));
  }
  return result;
}

function buildContentFontMaps(
  dictionaries: ReadonlyMap<number, string>,
): Map<number, Map<string, number>> {
  const map = new Map<number, Map<string, number>>();
  for (const dict of dictionaries.values()) {
    if (getPdfDictName(dict, "/Type") !== "/Page") continue;
    const fonts = collectFontResources(dict, dictionaries);
    if (fonts.size === 0) continue;
    const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Contents");
    if (!entry) continue;
    for (const m of dict.slice(entry.valueStart, entry.valueEnd).matchAll(/(\d+)\s+\d+\s+R\b/g)) {
      if (m[1]) map.set(Number.parseInt(m[1], 10), fonts);
    }
  }
  return map;
}

function isBinaryNonTextStream(
  dict: string,
  fontFileIds: ReadonlySet<number>,
  id: number,
): boolean {
  return (
    fontFileIds.has(id) ||
    getPdfDictName(dict, "/Type") === "/XRef" ||
    getPdfDictName(dict, "/Subtype") === "/Image"
  );
}

function collectFontFileIds(dictionaries: ReadonlyMap<number, string>): Set<number> {
  const ids = new Set<number>();
  for (const dict of dictionaries.values()) {
    for (const key of ["/FontFile", "/FontFile2", "/FontFile3"]) {
      const ref = getPdfDictRef(dict, key);
      if (ref !== undefined) ids.add(ref);
    }
  }
  return ids;
}

function hasUnparsedStreamAfterDict(bodyBytes: Uint8Array): boolean {
  const dictEnd = findDictionaryEnd(bodyBytes, 0);
  return (
    dictEnd >= 0 &&
    startsWithToken(bodyBytes, skipSpaceOrComments(bodyBytes, dictEnd), STREAM_KEYWORD)
  );
}

function pushDecodedStreamCorpus(bytes: Uint8Array, corpus: string[]): string {
  const text = decodeRawLatin1(bytes);
  corpus.push(text, UTF8_DECODER.decode(bytes));
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    corpus.push(UTF16BE_DECODER.decode(bytes.subarray(2)));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    corpus.push(UTF16LE_DECODER.decode(bytes.subarray(2)));
  }
  return text;
}

/**
 * Extracts searchable text from PDF dictionaries, compressed/uncompressed streams,
 * `/ObjStm` object streams, UTF-16/UTF-8/hex strings, `TJ` arrays, and `/ToUnicode` CMaps (#1161).
 */
export function extractPdfVerificationText(
  objects: readonly ParsedIndirectObject[],
): StreamExtractionResult {
  const corpus: string[] = [];
  const reasons: string[] = [];
  const dictionaries = new Map<number, string>();
  const streams = new Map<number, Uint8Array>();
  let inspectedStreams = 0;
  let uninspectedStreams = 0;

  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = stripPdfComments(
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes),
    );
    dictionaries.set(obj.objectNumber, dict);
    if (sp) streams.set(obj.objectNumber, obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd));
    else if (hasUnparsedStreamAfterDict(obj.bodyBytes)) {
      uninspectedStreams += 1;
      reasons.push(`Object ${obj.objectNumber} contains an unparseable stream.`);
    }
  }

  const fontFileIds = collectFontFileIds(dictionaries);
  const contentFontMaps = buildContentFontMaps(dictionaries);
  const registry = buildFontRegistry(dictionaries, streams, reasons);

  for (const [id, dict] of dictionaries) {
    if (getPdfDictName(dict, "/Type") !== "/XRef") collectDictionaryStrings(dict, corpus);
    const rawStream = streams.get(id);
    if (!rawStream || isBinaryNonTextStream(dict, fontFileIds, id)) continue;

    const decoded = decodeStreamPayload(rawStream, dict);
    if (!decoded.ok) {
      uninspectedStreams += 1;
      reasons.push(`Object ${id}: ${decoded.reason}`);
      continue;
    }
    inspectedStreams += 1;
    const text = pushDecodedStreamCorpus(decoded.bytes, corpus);
    const ownFonts = collectFontResources(dict, dictionaries);
    const fontMap = ownFonts.size > 0 ? ownFonts : (contentFontMaps.get(id) ?? ownFonts);
    extractStringsAndOperators(text, fontMap, registry, corpus, reasons);
  }

  return {
    corpus,
    unverifiedReasons: [...new Set(reasons)],
    inspectedStreams,
    uninspectedStreams,
  };
}
