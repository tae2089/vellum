import { VellumError } from "./errors.js";
import {
  buildClassicTrailer,
  conversionMetadata,
  readClassicSource,
  xrefReference,
} from "./pdf-classic-xref.js";
import { concatBytes } from "./pdf-crypto.js";
import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { zlibDeflateSync } from "./pdf-flate.js";
import { zlibInflateSync } from "./pdf-flate-inflate.js";
import {
  detectPdfEncryptionState,
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  type ParsedIndirectObject,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeLatin1Fast, decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";

const SENSITIVE_INFO_KEYS = new Set([
  "/Title",
  "/Author",
  "/Subject",
  "/Keywords",
  "/Creator",
  "/Producer",
  "/CreationDate",
  "/ModDate",
]);
const PDF_HEADER = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
const MAX_XMP_INFLATE_BYTES = 16 * 1024 * 1024;
const XMP_BLOCK_RE = /<x:xmpmeta[\s\S]*?<\/x:xmpmeta>|<rdf:RDF[\s\S]*?<\/rdf:RDF>/gi;

function assertEncryptionScrubbable(pdfBytes: Uint8Array): void {
  const encState = detectPdfEncryptionState(pdfBytes);
  if (encState === "encrypted") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub PDF metadata: document is encrypted.",
    );
  }
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub PDF metadata: PDF structure or encryption state could not be determined.",
    );
  }
}

function assertScrubbablePdf(pdfBytes: Uint8Array, objects: readonly ParsedIndirectObject[]): void {
  const hasObjStmDict = objects.some((obj) => {
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    return scanPdfDictEntries(dict).some(
      (e) =>
        e.decodedKey === "/Type" &&
        /^\/(?:ObjStm|XRef)\b/.test(dict.slice(e.valueStart, e.valueEnd)),
    );
  });
  if (
    hasObjStmDict ||
    ((hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef")) &&
      hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes)))
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub PDF metadata: compressed /ObjStm or /XRef streams are not supported.",
    );
  }
}

function blankBytesInPlace(
  target: Uint8Array,
  start: number,
  end: number,
  openByte: number,
  closeByte: number,
): void {
  if (end - start < 2) return;
  target[start] = openByte;
  target[start + 1] = closeByte;
  target.fill(0x20, start + 2, end);
}

function collectRefsOutsideObject(
  objects: readonly ParsedIndirectObject[],
  excludeObjNum: number,
): Set<number> {
  const refs = new Set<number>();
  for (const obj of objects) {
    if (obj.objectNumber === excludeObjNum) continue;
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    for (const m of dict.matchAll(/(\d+)\s+\d+\s+R\b/g)) {
      if (m[1]) refs.add(Number.parseInt(m[1], 10));
    }
  }
  return refs;
}

function scrubStandaloneStringObject(
  target: Uint8Array,
  baseOffset: number,
  obj: ParsedIndirectObject,
): void {
  const raw = decodeRawLatin1(obj.bodyBytes);
  const start = raw.search(/\S/);
  if (start < 0) return;
  const ch = raw[start];
  if (ch === "(") {
    const end = raw.lastIndexOf(")") + 1;
    if (end > start + 1)
      blankBytesInPlace(target, baseOffset + start, baseOffset + end, 0x28, 0x29);
  } else if (ch === "<" && raw[start + 1] !== "<") {
    const end = raw.indexOf(">", start + 1) + 1;
    if (end > start + 1)
      blankBytesInPlace(target, baseOffset + start, baseOffset + end, 0x3c, 0x3e);
  }
}

function scrubInfoObjectInPlace(
  target: Uint8Array,
  pdfBytes: Uint8Array,
  infoObj: ParsedIndirectObject,
  byId: ReadonlyMap<number, ParsedIndirectObject>,
  objects: readonly ParsedIndirectObject[],
): void {
  if (splitObjectStream(infoObj.bodyBytes)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub PDF metadata: trailer /Info object is unexpectedly a stream.",
    );
  }
  const dict = decodeRawLatin1(infoObj.bodyBytes);
  const infoBase = infoObj.bodyBytes.byteOffset - pdfBytes.byteOffset;
  const sharedRefs = collectRefsOutsideObject(objects, infoObj.objectNumber);

  for (const entry of scanPdfDictEntries(dict)) {
    if (!SENSITIVE_INFO_KEYS.has(entry.decodedKey)) continue;
    const val = dict.slice(entry.valueStart, entry.valueEnd).trim();
    const absStart = infoBase + entry.valueStart;
    const absEnd = infoBase + entry.valueEnd;
    if (val.startsWith("(") && val.endsWith(")")) {
      blankBytesInPlace(target, absStart, absEnd, 0x28, 0x29);
      continue;
    }
    if (val.startsWith("<") && !val.startsWith("<<") && val.endsWith(">")) {
      blankBytesInPlace(target, absStart, absEnd, 0x3c, 0x3e);
      continue;
    }
    const refMatch = /^(\d+)\s+(\d+)\s+R$/.exec(val);
    if (refMatch?.[1]) {
      const refId = Number.parseInt(refMatch[1], 10);
      blankBytesInPlace(target, absStart, absEnd, 0x28, 0x29);
      const refObj = byId.get(refId);
      if (refObj && !sharedRefs.has(refId)) {
        scrubStandaloneStringObject(
          target,
          refObj.bodyBytes.byteOffset - pdfBytes.byteOffset,
          refObj,
        );
      }
    }
  }
}

function collectMetadataObjectIds(
  objects: readonly ParsedIndirectObject[],
  byId: ReadonlyMap<number, ParsedIndirectObject>,
  rootId: number,
): Set<number> {
  const ids = new Set<number>();
  const catalog = rootId > 0 ? byId.get(rootId) : undefined;
  if (catalog) {
    const dict = decodeRawLatin1(catalog.bodyBytes);
    const metaEntry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Metadata");
    if (metaEntry) {
      const ref = /^(\d+)\s+\d+\s+R$/.exec(
        dict.slice(metaEntry.valueStart, metaEntry.valueEnd).trim(),
      );
      if (ref?.[1]) ids.add(Number.parseInt(ref[1], 10));
    }
  }
  for (const obj of objects) {
    const sp = splitObjectStream(obj.bodyBytes);
    if (!sp) continue;
    const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, sp.dictEnd));
    if (/\/Type\s*\/Metadata\b/.test(dict) && /\/Subtype\s*\/XML\b/.test(dict)) {
      ids.add(obj.objectNumber);
    }
  }
  return ids;
}

function rebuildPdfWithUpdatedStreams(
  baseBytes: Uint8Array,
  objects: readonly ParsedIndirectObject[],
  replacements: ReadonlyMap<number, Uint8Array>,
  fields: ReadonlyMap<string, string>,
  rootId: number,
): Uint8Array {
  const chunks: Uint8Array[] = [PDF_HEADER];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = PDF_HEADER.byteLength;
  let maxId = rootId;

  for (const obj of objects) {
    maxId = Math.max(maxId, obj.objectNumber);
    offsets.set(obj.objectNumber, cursor);
    generations.set(obj.objectNumber, obj.generationNumber);
    const baseOffset = obj.bodyBytes.byteOffset - baseBytes.byteOffset;
    const sp = splitObjectStream(obj.bodyBytes);
    const replacedStream = replacements.get(obj.objectNumber);
    const head = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    if (sp && replacedStream) {
      const rawDict = decodeRawLatin1(baseBytes.subarray(baseOffset, baseOffset + sp.dictEnd));
      const newDict = stripBalancedPdfDictEntry(rawDict, "/Length").text.replace(
        />>\s*$/,
        ` /Length ${replacedStream.byteLength} >>`,
      );
      const sHead = encodeRawLatin1(`${newDict}\nstream\n`);
      const sTail = encodeRawLatin1("\nendstream\nendobj\n");
      chunks.push(head, sHead, replacedStream, sTail);
      cursor += head.byteLength + sHead.byteLength + replacedStream.byteLength + sTail.byteLength;
    } else {
      const body = baseBytes.subarray(baseOffset, baseOffset + obj.bodyBytes.byteLength);
      chunks.push(head, body, tail);
      cursor += head.byteLength + body.byteLength + tail.byteLength;
    }
  }
  const trailer = buildClassicTrailer(offsets, generations, cursor, {
    size: maxId + 1,
    rootRef: xrefReference(rootId, generations),
    ...conversionMetadata(fields, objects),
  });
  chunks.push(trailer);
  return concatBytes(chunks);
}

function scrubXmpStreams(
  target: Uint8Array,
  pdfBytes: Uint8Array,
  objects: readonly ParsedIndirectObject[],
  metaIds: ReadonlySet<number>,
): Map<number, Uint8Array> {
  const compressedReplacements = new Map<number, Uint8Array>();
  for (const obj of objects) {
    if (!metaIds.has(obj.objectNumber)) continue;
    const sp = splitObjectStream(obj.bodyBytes);
    if (!sp) continue;
    const dict = decodeRawLatin1(obj.bodyBytes.subarray(0, sp.dictEnd));
    const filterEntry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Filter");
    const filterVal = filterEntry
      ? dict.slice(filterEntry.valueStart, filterEntry.valueEnd).trim()
      : "";
    const streamStart = obj.bodyBytes.byteOffset - pdfBytes.byteOffset + sp.dataStart;
    const streamEnd = obj.bodyBytes.byteOffset - pdfBytes.byteOffset + sp.dataEnd;
    if (!filterVal) {
      const rawXml = decodeRawLatin1(target.subarray(streamStart, streamEnd));
      target.set(
        encodeRawLatin1(rawXml.replace(XMP_BLOCK_RE, (m) => " ".repeat(m.length))),
        streamStart,
      );
      continue;
    }
    if (filterVal === "/FlateDecode" || filterVal === "[/FlateDecode]") {
      const inflated = zlibInflateSync(
        target.subarray(streamStart, streamEnd),
        MAX_XMP_INFLATE_BYTES,
      );
      if (!inflated) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Cannot scrub PDF metadata: failed to decompress XMP stream in object ${obj.objectNumber}.`,
        );
      }
      const rawXml = decodeRawLatin1(inflated);
      const scrubbedXml = rawXml.replace(XMP_BLOCK_RE, (m) => " ".repeat(m.length));
      if (scrubbedXml !== rawXml) {
        compressedReplacements.set(obj.objectNumber, zlibDeflateSync(encodeRawLatin1(scrubbedXml)));
      }
      continue;
    }
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot scrub PDF metadata: unsupported XMP /Metadata filter ${filterVal}.`,
    );
  }
  return compressedReplacements;
}

/**
 * Scrubs sensitive trailer `/Info` entries (literal, hex, and unshared indirect string refs)
 * and XMP `/Metadata` streams without altering bookmarks or other objects. Preserves exact
 * byte offsets via space-padding so xref remains valid; rebuilds xref only when a compressed
 * `/FlateDecode` XMP stream changes length. Throws `VellumError` on encrypted, unknown,
 * `/ObjStm`, `/XRef`, or unresolvable metadata inputs (#1043, #1154, #1161).
 */
export function scrubPdfMetadataBytes(pdfBytes: Uint8Array): Uint8Array {
  assertEncryptionScrubbable(pdfBytes);
  const { objects, fields } = readClassicSource(pdfBytes);
  assertScrubbablePdf(pdfBytes, objects);
  if (fields.has("Encrypt")) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub PDF metadata: document is encrypted.",
    );
  }
  const byId = new Map(objects.map((o) => [o.objectNumber, o]));
  const out = new Uint8Array(pdfBytes);
  const infoField = fields.get("Info");
  if (infoField !== undefined) {
    const infoMatch = /^(\d+)\s+(\d+)\s+R$/.exec(infoField.trim());
    const infoObj = infoMatch?.[1] ? byId.get(Number.parseInt(infoMatch[1], 10)) : undefined;
    if (!infoObj) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Cannot scrub PDF metadata: trailer /Info object could not be resolved.",
      );
    }
    scrubInfoObjectInPlace(out, pdfBytes, infoObj, byId, objects);
  }
  const rootMatch = /^(\d+)\s+\d+\s+R$/.exec((fields.get("Root") ?? "").trim());
  const rootId = rootMatch?.[1] ? Number.parseInt(rootMatch[1], 10) : 0;
  const metaIds = collectMetadataObjectIds(objects, byId, rootId);
  const compressedXmp = scrubXmpStreams(out, pdfBytes, objects, metaIds);
  if (compressedXmp.size > 0 && rootId > 0) {
    return rebuildPdfWithUpdatedStreams(out, objects, compressedXmp, fields, rootId);
  }
  return out;
}
