import { parseTrueTypeMetrics } from "./adapters/docx/docx-pdf-font.js";
import {
  assertPdfObjectNumber,
  type PdfTrailerMetadata,
  parseRewriteObjects,
} from "./pdf-classic-xref.js";
import {
  getPdfDictArrayInner,
  getPdfDictName,
  getPdfDictRef,
  hasTopLevelPdfDictKey,
} from "./pdf-dict-read.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { PdfFontMappings } from "./pdf-font-mappings.js";
import { splitObjectStream } from "./pdf-object-parser.js";
import { decodeLatin1Fast, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export interface EmbedUnembeddedFontsResult {
  bytes: Uint8Array;
  embeddedCount: number;
  warnings: string[];
}

export interface ClassicTrailerRef extends PdfTrailerMetadata {
  size: number;
  rootRef: string;
  rootNum: number;
  prevXref: number;
}

export interface IncrementalPdfObject {
  id: number;
  bytes: Uint8Array;
  generation?: number;
}

function makeObjBytes(id: number, body: string, generation = 0): Uint8Array {
  return encodeRawLatin1(`${id} ${generation} obj\n${body}\nendobj\n`);
}

function makeStreamBytes(id: number, dict: string, data: Uint8Array): Uint8Array {
  const head = encodeRawLatin1(`${id} 0 obj\n${dict}\nstream\n`);
  const tail = encodeRawLatin1("\nendstream\nendobj\n");
  const buf = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
  buf.set(head, 0);
  buf.set(data, head.byteLength);
  buf.set(tail, head.byteLength + data.byteLength);
  return buf;
}

function hasFontFile(dict: string, objMap: ReadonlyMap<number, string>): boolean {
  const ref = getPdfDictRef(dict, "/FontDescriptor");
  const descriptor = ref !== undefined ? (objMap.get(ref) ?? "") : dict;
  return (
    hasTopLevelPdfDictKey(descriptor, "/FontFile") ||
    hasTopLevelPdfDictKey(descriptor, "/FontFile2") ||
    hasTopLevelPdfDictKey(descriptor, "/FontFile3")
  );
}

function buildCidToGidBytes(cidToGid: ReadonlyMap<number, number>): Uint8Array {
  let maxCid = 0;
  for (const cid of cidToGid.keys()) {
    if (cid <= 0xffff && cid > maxCid) maxCid = cid;
  }
  const map = new Uint8Array((maxCid + 1) * 2);
  for (const [cid, gid] of cidToGid.entries()) {
    if (cid >= 0 && cid <= maxCid) {
      map[cid * 2] = (gid >>> 8) & 0xff;
      map[cid * 2 + 1] = gid & 0xff;
    }
  }
  return map;
}

function buildIdentityUcs2ToUnicodeCMap(): Uint8Array {
  const ranges: string[] = [];
  for (let hi = 0; hi <= 0xff; hi++) {
    const h = hi.toString(16).toUpperCase().padStart(2, "0");
    ranges.push(`<${h}00> <${h}FF> <${h}00>`);
  }
  const body = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    "100 beginbfrange",
    ...ranges.slice(0, 100),
    "endbfrange",
    "100 beginbfrange",
    ...ranges.slice(100, 200),
    "endbfrange",
    "56 beginbfrange",
    ...ranges.slice(200),
    "endbfrange",
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
  return encodeRawLatin1(body);
}

function getType0Encoding(dict: string): "ucs2" | "identity" | "other" {
  if (getPdfDictName(dict, "/Subtype") !== "/Type0") return "other";
  const enc = getPdfDictName(dict, "/Encoding");
  if (enc === "/UniKS-UCS2-H" || enc === "/UniGB-UCS2-H" || enc === "/UniJIS-UCS2-H") return "ucs2";
  if (enc === "/Identity-H") return "identity";
  return "other";
}

function buildFontDescriptorObj(fdId: number, baseName: string, ffId: number) {
  return {
    id: fdId,
    bytes: makeObjBytes(
      fdId,
      `<< /Type /FontDescriptor /FontName /${baseName} /Flags 32 /FontBBox [-100 -250 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 ${ffId} 0 R >>`,
    ),
  };
}

interface FontAllocCtx {
  nextId: () => number;
  rewriteFont: (id: number, body: string) => void;
  ensureFontFile: () => number;
  ensureTtf: () => ReturnType<typeof parseTrueTypeMetrics>;
  ensureUcs2CidMap: () => number | null;
  ensureIdentityToUnicode: () => number;
}

function buildIdentityCidMapId(
  origDict: string,
  ttfCmap: ReadonlyMap<number, number>,
  mappings: PdfFontMappings,
  alloc: FontAllocCtx,
  newObjects: IncrementalPdfObject[],
): number | null {
  const cidToUni = mappings.read(origDict);
  if (!cidToUni) return null;
  const cidToGid = new Map<number, number>();
  for (const [cid, uni] of cidToUni.entries()) {
    const gid = ttfCmap.get(uni);
    if (gid !== undefined) cidToGid.set(cid, gid);
  }
  const mapBytes = buildCidToGidBytes(cidToGid);
  const mapId = alloc.nextId();
  newObjects.push({
    id: mapId,
    bytes: makeStreamBytes(mapId, `<< /Length ${mapBytes.byteLength} >>`, mapBytes),
  });
  return mapId;
}

function processType0Font(
  objNum: number,
  origDict: string,
  objMap: ReadonlyMap<number, string>,
  mappings: PdfFontMappings,
  alloc: FontAllocCtx,
  newObjects: IncrementalPdfObject[],
  warnings: string[],
): number {
  const descInner = getPdfDictArrayInner(origDict, "/DescendantFonts");
  const descMatch = descInner ? /^\s*(\d+)\s+\d+\s+R\b/.exec(descInner)?.[1] : undefined;
  const cidObjNum = descMatch ? Number.parseInt(descMatch, 10) : 0;
  const cidDict = objMap.get(cidObjNum);
  if (!cidDict || hasFontFile(cidDict, objMap)) return 0;

  const encKind = getType0Encoding(origDict);
  if (encKind === "other") {
    warnings.push(`Font object ${objNum}: unsupported Type0 CMap left unembedded.`);
    return 0;
  }
  const ttf = alloc.ensureTtf();
  if (!ttf) {
    warnings.push(`Font object ${objNum}: font bytes are not parseable TrueType; Type0 skipped.`);
    return 0;
  }
  let mapId: number | null = null;
  if (encKind === "ucs2") {
    mapId = alloc.ensureUcs2CidMap();
    const toUniId = hasTopLevelPdfDictKey(origDict, "/ToUnicode")
      ? 0
      : alloc.ensureIdentityToUnicode();
    let nextType0 = stripBalancedPdfDictEntry(origDict.trim(), "/Encoding").text;
    const toUniPatch = toUniId > 0 ? ` /ToUnicode ${toUniId} 0 R` : "";
    nextType0 = nextType0.replace(/>>\s*$/, ` /Encoding /Identity-H${toUniPatch} >>`);
    alloc.rewriteFont(objNum, nextType0);
  } else {
    mapId = buildIdentityCidMapId(origDict, ttf.cmap, mappings, alloc, newObjects);
    if (mapId === null) {
      warnings.push(
        `Font object ${objNum}: Identity-H font lacks /ToUnicode mapping; skipped to avoid garbled glyphs.`,
      );
      return 0;
    }
  }
  if (mapId === null) return 0;
  const fdId = alloc.nextId();
  const baseName = getPdfDictName(cidDict, "/BaseFont")?.slice(1) ?? "VellumEmbedded";
  newObjects.push(buildFontDescriptorObj(fdId, baseName, alloc.ensureFontFile()));
  let patched = stripBalancedPdfDictEntry(cidDict.trim(), "/FontDescriptor").text;
  patched = stripBalancedPdfDictEntry(patched, "/CIDToGIDMap").text;
  patched = patched.replace(/>>\s*$/, ` /FontDescriptor ${fdId} 0 R /CIDToGIDMap ${mapId} 0 R >>`);
  alloc.rewriteFont(cidObjNum, patched);
  return 1;
}

function processSingleFontEntry(
  objNum: number,
  origDict: string,
  objMap: ReadonlyMap<number, string>,
  mappings: PdfFontMappings,
  alloc: FontAllocCtx,
  newObjects: IncrementalPdfObject[],
  warnings: string[],
): number {
  const type = getPdfDictName(origDict, "/Type");
  const sub = getPdfDictName(origDict, "/Subtype");
  if (type !== "/Font" || sub === "/Type3") return 0;
  if (hasFontFile(origDict, objMap)) return 0;

  if (sub === "/Type0") {
    return processType0Font(objNum, origDict, objMap, mappings, alloc, newObjects, warnings);
  }
  if (sub === "/CIDFontType0" || sub === "/CIDFontType2") return 0;

  const baseName = getPdfDictName(origDict, "/BaseFont")?.slice(1) ?? "VellumFallback";
  const fdId = alloc.nextId();
  newObjects.push(buildFontDescriptorObj(fdId, baseName, alloc.ensureFontFile()));
  const patched = stripBalancedPdfDictEntry(origDict.trim(), "/FontDescriptor").text.replace(
    />>\s*$/,
    ` /FontDescriptor ${fdId} 0 R >>`,
  );
  alloc.rewriteFont(objNum, patched);
  return 1;
}

/**
 * Attaches an embedded `/FontFile2` stream, `/FontDescriptor`, and (for Type0 CID fonts)
 * a CID-indexed `/CIDToGIDMap` stream (#739, #818, #1023).
 * Identity-H fonts without `/ToUnicode` and unsupported CID encodings are skipped with warnings.
 */
export function embedUnembeddedFontsImpl(
  pdfBytes: Uint8Array,
  fontBytes: Uint8Array,
  trailer: ClassicTrailerRef,
  appendFn: (
    orig: Uint8Array,
    objs: IncrementalPdfObject[],
    nextSize: number,
    tr: ClassicTrailerRef,
  ) => Uint8Array,
  objects = parseRewriteObjects(pdfBytes),
): EmbedUnembeddedFontsResult {
  assertPdfObjectNumber(trailer.rootNum);
  const objMap = new Map<number, string>();
  const generations = new Map<number, number>();
  const rawStreamMap = new Map<number, Uint8Array>();
  let maxId = trailer.size - 1;
  for (const o of objects) {
    maxId = Math.max(maxId, o.objectNumber);
    if (o.generationNumber !== 0) generations.set(o.objectNumber, o.generationNumber);
    const sp = splitObjectStream(o.bodyBytes);
    objMap.set(
      o.objectNumber,
      decodeLatin1Fast(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes),
    );
    if (sp) rawStreamMap.set(o.objectNumber, o.bodyBytes.subarray(sp.dataStart, sp.dataEnd));
  }
  let ttfParsed = false;
  let ttf: ReturnType<typeof parseTrueTypeMetrics> = null;
  let nextId = maxId + 1;
  let embeddedCount = 0;
  let fontFileId = 0;
  let ucs2CidMapId = 0;
  let identityToUniId = 0;
  const warnings: string[] = [];
  const newObjects: IncrementalPdfObject[] = [];
  const ensureTtf = () => {
    if (!ttfParsed) {
      ttfParsed = true;
      ttf = parseTrueTypeMetrics(fontBytes);
    }
    return ttf;
  };
  const alloc: FontAllocCtx = {
    nextId: () => {
      assertPdfObjectNumber(nextId);
      return nextId++;
    },
    rewriteFont: (id, body) => {
      const generation = generations.get(id) ?? 0;
      newObjects.push({ id, generation, bytes: makeObjBytes(id, body, generation) });
    },
    ensureTtf,
    ensureFontFile: () => {
      if (!fontFileId) {
        fontFileId = alloc.nextId();
        newObjects.push({
          id: fontFileId,
          bytes: makeStreamBytes(
            fontFileId,
            `<< /Length ${fontBytes.byteLength} /Length1 ${fontBytes.byteLength} >>`,
            fontBytes,
          ),
        });
      }
      return fontFileId;
    },
    ensureUcs2CidMap: () => {
      const parsed = ensureTtf();
      if (!parsed) return null;
      if (!ucs2CidMapId) {
        const mapBytes = buildCidToGidBytes(parsed.cmap);
        ucs2CidMapId = alloc.nextId();
        newObjects.push({
          id: ucs2CidMapId,
          bytes: makeStreamBytes(ucs2CidMapId, `<< /Length ${mapBytes.byteLength} >>`, mapBytes),
        });
      }
      return ucs2CidMapId;
    },
    ensureIdentityToUnicode: () => {
      if (!identityToUniId) {
        const cmapBytes = buildIdentityUcs2ToUnicodeCMap();
        identityToUniId = alloc.nextId();
        newObjects.push({
          id: identityToUniId,
          bytes: makeStreamBytes(
            identityToUniId,
            `<< /Length ${cmapBytes.byteLength} >>`,
            cmapBytes,
          ),
        });
      }
      return identityToUniId;
    },
  };
  const mappings = new PdfFontMappings(objMap, rawStreamMap);
  for (const [objNum, origDict] of objMap.entries()) {
    embeddedCount += processSingleFontEntry(
      objNum,
      origDict,
      objMap,
      mappings,
      alloc,
      newObjects,
      warnings,
    );
  }
  return {
    bytes: embeddedCount > 0 ? appendFn(pdfBytes, newObjects, nextId, trailer) : pdfBytes,
    embeddedCount,
    warnings,
  };
}
