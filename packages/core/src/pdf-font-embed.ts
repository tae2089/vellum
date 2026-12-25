import { parseTrueTypeMetrics } from "./adapters/docx/docx-pdf-font.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeLatin1Fast, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export interface EmbedUnembeddedFontsResult {
  bytes: Uint8Array;
  embeddedCount: number;
  warnings: string[];
}

export interface ClassicTrailerRef {
  size: number;
  rootRef: string;
  rootNum: number;
  prevXref: number;
}

function makeObjBytes(id: number, body: string): Uint8Array {
  return encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`);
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

function isFontUnembedded(dict: string): boolean {
  if (!/\/Type\s*\/Font\b/.test(dict) || /\/Subtype\s*\/Type3\b/.test(dict)) return false;
  return !/\/FontFile[23]?\b/.test(dict);
}

function buildUnicodeCidToGidMap(cmap: ReadonlyMap<number, number>): Uint8Array {
  let maxCode = 0;
  for (const cp of cmap.keys()) {
    if (cp <= 0xffff && cp > maxCode) maxCode = cp;
  }
  const map = new Uint8Array((maxCode + 1) * 2);
  for (const [cp, gid] of cmap.entries()) {
    if (cp >= 0 && cp <= maxCode) {
      map[cp * 2] = (gid >>> 8) & 0xff;
      map[cp * 2 + 1] = gid & 0xff;
    }
  }
  return map;
}

function isUcs2Type0Font(dict: string): boolean {
  return (
    /\/Subtype\s*\/Type0\b/.test(dict) &&
    /\/Encoding\s*\/(?:UniKS-UCS2-H|Identity-H|UniGB-UCS2-H|UniJIS-UCS2-H)\b/.test(dict)
  );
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

function processSingleFontEntry(
  objNum: number,
  origDict: string,
  objMap: ReadonlyMap<number, string>,
  alloc: { nextId: () => number; ensureFontFile: () => number; ensureCidMap: () => number | null },
  newObjects: { id: number; bytes: Uint8Array }[],
  warnings: string[],
): number {
  if (!isFontUnembedded(origDict)) return 0;
  const descRef = /\/FontDescriptor\s+(\d+)\s+\d+\s+R/.exec(origDict)?.[1];
  if (descRef && /\/FontFile[23]?\b/.test(objMap.get(Number.parseInt(descRef, 10)) ?? "")) return 0;

  if (/\/Subtype\s*\/Type0\b/.test(origDict)) {
    if (!isUcs2Type0Font(origDict)) {
      warnings.push(`Font object ${objNum}: unsupported Type0 CMap left unembedded.`);
      return 0;
    }
    const mapId = alloc.ensureCidMap();
    if (mapId === null) {
      warnings.push(`Font object ${objNum}: font bytes are not parseable TrueType; Type0 skipped.`);
      return 0;
    }
    const descId = /\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/.exec(origDict)?.[1];
    const cidObjNum = descId ? Number.parseInt(descId, 10) : 0;
    const cidDict = objMap.get(cidObjNum);
    if (!cidDict) return 0;
    const fdId = alloc.nextId();
    const baseName = /\/BaseFont\s*\/([^\s/<>[\]()]+)/.exec(cidDict)?.[1] ?? "VellumEmbedded";
    newObjects.push(buildFontDescriptorObj(fdId, baseName, alloc.ensureFontFile()));
    let patched = stripBalancedPdfDictEntry(cidDict.trim(), "/FontDescriptor").text;
    patched = stripBalancedPdfDictEntry(patched, "/CIDToGIDMap").text;
    patched = patched.replace(
      />>\s*$/,
      ` /FontDescriptor ${fdId} 0 R /CIDToGIDMap ${mapId} 0 R >>`,
    );
    newObjects.push({ id: cidObjNum, bytes: makeObjBytes(cidObjNum, patched) });
    return 1;
  }
  if (/\/Subtype\s*\/CIDFontType[02]\b/.test(origDict)) return 0;

  const baseName = /\/BaseFont\s*\/([^\s/<>[\]()]+)/.exec(origDict)?.[1] ?? "VellumFallback";
  const fdId = alloc.nextId();
  newObjects.push(buildFontDescriptorObj(fdId, baseName, alloc.ensureFontFile()));
  const patched = stripBalancedPdfDictEntry(origDict.trim(), "/FontDescriptor").text.replace(
    />>\s*$/,
    ` /FontDescriptor ${fdId} 0 R >>`,
  );
  newObjects.push({ id: objNum, bytes: makeObjBytes(objNum, patched) });
  return 1;
}

/**
 * Attaches an embedded `/FontFile2` stream, `/FontDescriptor`, and (for UCS2/Identity Type0
 * CID fonts) a Unicode-accurate `/CIDToGIDMap` stream (#739, #818).
 * Unsupported CID encodings are skipped safely with a warning.
 */
export function embedUnembeddedFontsImpl(
  pdfBytes: Uint8Array,
  fontBytes: Uint8Array,
  trailer: ClassicTrailerRef,
  appendFn: (
    orig: Uint8Array,
    objs: { id: number; bytes: Uint8Array }[],
    nextSize: number,
    tr: ClassicTrailerRef,
  ) => Uint8Array,
): EmbedUnembeddedFontsResult {
  const objMap = new Map<number, string>();
  let maxId = trailer.size - 1;
  for (const o of parseIndirectObjects(pdfBytes)) {
    maxId = Math.max(maxId, o.objectNumber);
    const sp = splitObjectStream(o.bodyBytes);
    objMap.set(
      o.objectNumber,
      decodeLatin1Fast(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes),
    );
  }
  let ttfParsed = false;
  let ttf: ReturnType<typeof parseTrueTypeMetrics> = null;
  let nextId = maxId + 1;
  let embeddedCount = 0;
  let fontFileId = 0;
  let cidMapId = 0;
  const warnings: string[] = [];
  const newObjects: { id: number; bytes: Uint8Array }[] = [];
  const alloc = {
    nextId: () => nextId++,
    ensureFontFile: () => {
      if (!fontFileId) {
        fontFileId = nextId++;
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
    ensureCidMap: () => {
      if (!ttfParsed) {
        ttfParsed = true;
        ttf = parseTrueTypeMetrics(fontBytes);
      }
      if (!ttf) return null;
      if (!cidMapId) {
        const mapBytes = buildUnicodeCidToGidMap(ttf.cmap);
        cidMapId = nextId++;
        newObjects.push({
          id: cidMapId,
          bytes: makeStreamBytes(cidMapId, `<< /Length ${mapBytes.byteLength} >>`, mapBytes),
        });
      }
      return cidMapId;
    },
  };
  for (const [objNum, origDict] of objMap.entries()) {
    embeddedCount += processSingleFontEntry(objNum, origDict, objMap, alloc, newObjects, warnings);
  }
  return {
    bytes: embeddedCount > 0 ? appendFn(pdfBytes, newObjects, nextId, trailer) : pdfBytes,
    embeddedCount,
    warnings,
  };
}
