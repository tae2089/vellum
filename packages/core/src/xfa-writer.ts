import { VellumError } from "./errors.js";
import { buildClassicTrailer, readIncrementalSource } from "./pdf-classic-xref.js";
import {
  checkPdfDataLimit,
  MAX_XFA_BYTES,
  MAX_XFA_PACKETS,
  PdfDataBudget,
} from "./pdf-data-limits.js";
import { scanPdfDictEntries } from "./pdf-dict-strip.js";
import {
  findDictionaryEnd,
  type ParsedIndirectObject,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { parseAllPdfObjects } from "./pdf-objstm.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import {
  extractBalancedArrayInner,
  extractFirstTrailerIdHex,
  generateFreshPdfIdHex,
} from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferencePairs } from "./pdf-reference-scan.js";
import {
  findFirstDataElementSpan,
  findXdpRootCloseStart,
  XFA_DATA_NAMESPACE,
} from "./xfa-data-span.js";
import {
  assertValidXmlText,
  assertWellFormedXml,
  findExactTagSpans,
  hasChildXmlElement,
  isXmlWhitespace,
  validateTagName,
} from "./xfa-xml-scan.js";

export { assertWellFormedXml };

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8");

export interface SaveXfaValuesResult {
  bytes: Uint8Array;
  updatedXml: string;
  updatedObjectNumber: number;
}

function escapeXmlText(value: string): string {
  // References distinguish explicitly saved whitespace from empty element indentation.
  if (isXmlWhitespace(value)) return value.replace(/./gs, (char) => `&#${char.charCodeAt(0)};`);
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildSelfClosingWithValue(openTag: string, key: string, escapedVal: string): string {
  // Preserve attributes such as unit="USD" when expanding <amount unit="USD"/> (#1009).
  const attrs = openTag.slice(1 + key.length, openTag.lastIndexOf("/")).trimEnd();
  return `<${key}${attrs}>${escapedVal}</${key}>`;
}

function updateDataInner(dataInner: string, values: Record<string, string>): string {
  let out = dataInner;
  const additions: string[] = [];
  for (const [rawKey, rawVal] of Object.entries(values)) {
    const key = validateTagName(rawKey);
    assertValidXmlText(rawVal, `field "${key}"`);
    const escapedVal = escapeXmlText(rawVal);
    const spans = findExactTagSpans(out, key);
    if (spans.length > 1) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Ambiguous XFA field "${key}": found ${spans.length} matching elements.`,
      );
    }
    if (spans.length === 1 && spans[0]) {
      const span = spans[0];
      if (!span.selfClosing && hasChildXmlElement(out.slice(span.openTagEnd, span.closeTagStart))) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Cannot overwrite XFA group field "${key}" that contains child elements.`,
        );
      }
      const replacement = span.selfClosing
        ? buildSelfClosingWithValue(out.slice(span.start, span.end), key, escapedVal)
        : out.slice(span.start, span.openTagEnd) +
          escapedVal +
          out.slice(span.closeTagStart, span.end);
      out = out.slice(0, span.start) + replacement + out.slice(span.end);
    } else {
      additions.push(`<${key}>${escapedVal}</${key}>`);
    }
  }
  return additions.length > 0 ? `${out}${additions.join("")}` : out;
}

/**
 * Updates leaf field values inside `<xfa:data>` / `<data>` (paired or self-closing) outside XML
 * comments, preserving attributes, guarding group elements, and rejecting invalid XML chars
 * (#742, #800, #822, #838–#840, #1007–#1010).
 */
export function updateXfaDatasetsXml(xfaXml: string, values: Record<string, string>): string {
  const dataSpan = findFirstDataElementSpan(xfaXml);
  if (dataSpan) {
    if (dataSpan.selfClosing) {
      const rawOpen = xfaXml.slice(dataSpan.start, dataSpan.end);
      const attrs = rawOpen.slice(1 + dataSpan.tag.length, rawOpen.lastIndexOf("/")).trimEnd();
      const inner = updateDataInner("", values);
      const updated = `<${dataSpan.tag}${attrs}>${inner}</${dataSpan.tag}>`;
      return xfaXml.slice(0, dataSpan.start) + updated + xfaXml.slice(dataSpan.end);
    }
    const openTag = xfaXml.slice(dataSpan.start, dataSpan.openTagEnd);
    const innerRaw = xfaXml.slice(dataSpan.openTagEnd, dataSpan.closeTagStart);
    const inner = updateDataInner(innerRaw, values);
    const closeTag = xfaXml.slice(dataSpan.closeTagStart, dataSpan.end);
    const updated = `${openTag}${inner}${closeTag}`;
    return xfaXml.slice(0, dataSpan.start) + updated + xfaXml.slice(dataSpan.end);
  }

  const inserted = updateDataInner("", values);
  const block = `<xfa:datasets xmlns:xfa="${XFA_DATA_NAMESPACE}"><xfa:data>${inserted}</xfa:data></xfa:datasets>`;
  const closeStart = findXdpRootCloseStart(xfaXml);
  if (closeStart !== null) {
    return xfaXml.slice(0, closeStart) + block + xfaXml.slice(closeStart);
  }
  return `${xfaXml}${block}`;
}

function parseFilterList(dict: string): string[] {
  const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Filter");
  if (!entry) return [];
  const raw = dict.slice(entry.valueStart, entry.valueEnd).trim();
  if (raw.startsWith("[")) {
    const arr = extractBalancedArrayInner(raw, 0);
    return arr ? [...arr.inner.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1] ?? "") : [];
  }
  const single = /^\/([A-Za-z0-9]+)/.exec(raw)?.[1];
  return single ? [single] : [];
}

function packetReferences(inner: string) {
  const unique = new Set<number>();
  let count = 0;
  let datasetsObj: number | undefined;
  for (const { key, objectNumber } of pdfReferencePairs(inner)) {
    // Count every candidate, even aliases or references that cannot be resolved.
    checkPdfDataLimit("xfa-packets", ++count, MAX_XFA_PACKETS);
    unique.add(objectNumber);
    if (key.toLowerCase() === "(datasets)") datasetsObj ??= objectNumber;
  }
  const allObjs = [...unique];
  return { datasetsObj: datasetsObj ?? allObjs[0] ?? null, allObjs };
}

function findXfaEntryValue(dict: string, depth = 0): string | null {
  if (depth > 8 || !dict.trimStart().startsWith("<<")) return null;
  for (const entry of scanPdfDictEntries(dict)) {
    const raw = dict.slice(entry.valueStart, entry.valueEnd).trim();
    if (entry.decodedKey === "/XFA") return raw;
    if (entry.decodedKey === "/AcroForm" && raw.startsWith("<<")) {
      const nested = findXfaEntryValue(raw, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function findXfaReferences(objects: Iterable<ParsedIndirectObject>) {
  for (const obj of objects) {
    const end = findDictionaryEnd(obj.bodyBytes, 0);
    if (end < 0) continue;
    const dict = decodeLatin1Fast(obj.bodyBytes.subarray(0, end));
    const raw = findXfaEntryValue(dict);
    if (!raw) continue;
    if (raw.startsWith("[")) {
      const array = extractBalancedArrayInner(raw, 0);
      if (array) return packetReferences(array.inner);
      continue;
    }
    const singleRef = /^(\d+)\s+\d+\s+R\b/.exec(raw)?.[1];
    if (singleRef) {
      checkPdfDataLimit("xfa-packets", 1, MAX_XFA_PACKETS);
      const num = Number.parseInt(singleRef, 10);
      return { datasetsObj: num, allObjs: [num] };
    }
  }
  return { datasetsObj: null, allObjs: [] };
}

function openXfaPackets(pdfBytes: Uint8Array, parsed = parseAllPdfObjects(pdfBytes)) {
  const objects = new Map<number, ParsedIndirectObject>();
  for (const obj of parsed) objects.set(obj.objectNumber, obj);
  const refs = findXfaReferences(objects.values());
  const budget = new PdfDataBudget("xfa-bytes", MAX_XFA_BYTES);
  function readBytes(targetNum: number): Uint8Array | null {
    const obj = objects.get(targetNum);
    if (!obj) return null;
    const sp = splitObjectStream(obj.bodyBytes);
    if (!sp) return null;
    const filters = parseFilterList(decodeLatin1Fast(obj.bodyBytes.subarray(0, sp.dictEnd)));
    const flate = filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl");
    if (filters.length > 0 && !flate) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Unsupported /XFA stream filter: /${filters.join(", /")}.`,
      );
    }
    const bytes = budget.decode(obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd), flate);
    if (!bytes) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to decompress FlateDecode /XFA stream.",
      );
    }
    return bytes;
  }
  function read(target: number) {
    const bytes = readBytes(target);
    return bytes ? utf8Dec.decode(bytes) : null;
  }
  return { ...refs, read, readBytes };
}

/** Extracts the UTF-8 XML payload of the primary `/XFA` (or `datasets`) stream (#742, #800). */
export function extractXfaXmlFromPdf(pdfBytes: Uint8Array): string | null {
  const { datasetsObj, read } = openXfaPackets(pdfBytes);
  return datasetsObj === null ? null : read(datasetsObj);
}

/** Joins distinct XFA packets in order of first reference, under a shared byte budget. */
export function extractAllXfaXmlFromPdf(pdfBytes: Uint8Array): string | null {
  const { allObjs, read } = openXfaPackets(pdfBytes);
  const parts: string[] = [];
  for (const objNum of allObjs) {
    const xml = read(objNum);
    if (xml) parts.push(xml);
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function appendUpdatedXfaStream(
  pdfBytes: Uint8Array,
  objNum: number,
  xmlBytes: Uint8Array,
  source: ReturnType<typeof readIncrementalSource>,
): Uint8Array {
  const { size, generations, trailer } = source;
  const idFirstHex = trailer.idArray && extractFirstTrailerIdHex(`/ID ${trailer.idArray}`);
  const idArray = idFirstHex ? `[<${idFirstHex}> <${generateFreshPdfIdHex()}>]` : trailer.idArray;
  const chunks: Uint8Array[] = [pdfBytes];
  let offset = pdfBytes.byteLength;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.byteLength;
  };
  if (pdfBytes[pdfBytes.length - 1] !== 0x0a) push(utf8Enc.encode("\n"));

  const objOffset = offset;
  push(
    encodeRawLatin1(
      `${objNum} ${generations.get(objNum) ?? 0} obj\n<< /Length ${xmlBytes.byteLength} >>\nstream\n`,
    ),
  );
  push(xmlBytes);
  push(encodeRawLatin1("\nendstream\nendobj\n"));

  push(
    buildClassicTrailer(new Map([[objNum, objOffset]]), generations, offset, {
      ...trailer,
      size,
      ...(idArray ? { idArray } : {}),
    }),
  );

  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

/**
 * Updates XFA `<xfa:datasets>` field values inside a PDF using a non-destructive
 * incremental PDF update, refusing encrypted PDFs, preserving `/Info`/`/ID`, and
 * verifying XML well-formedness (#742, #800, #1010, #1016).
 */
export function saveXfaValuesToPdf(
  pdfBytes: Uint8Array,
  values: Record<string, string>,
): SaveXfaValuesResult {
  assertUnencryptedPdf(pdfBytes, "save XFA values");
  const source = readIncrementalSource(pdfBytes);
  const { datasetsObj, allObjs, read, readBytes } = openXfaPackets(pdfBytes, source.objects);
  if (datasetsObj === null) {
    throw new VellumError("PAGE_OPERATION_FAILED", "No /XFA datasets stream found in PDF.");
  }
  const currentXml = read(datasetsObj);
  if (currentXml === null) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unable to read /XFA XML stream payload.");
  }
  // Keep both the source and the replacement within the full-reader budget.
  let otherBytes = 0;
  for (const id of allObjs) {
    if (id !== datasetsObj) otherBytes += readBytes(id)?.byteLength ?? 0;
  }
  const updatedXml = updateXfaDatasetsXml(currentXml, values);
  checkPdfDataLimit("xfa-bytes", otherBytes + updatedXml.length, MAX_XFA_BYTES);
  const xmlBytes = utf8Enc.encode(updatedXml);
  checkPdfDataLimit("xfa-bytes", otherBytes + xmlBytes.byteLength, MAX_XFA_BYTES);
  assertWellFormedXml(updatedXml);
  const bytes = appendUpdatedXfaStream(pdfBytes, datasetsObj, xmlBytes, source);
  return { bytes, updatedXml, updatedObjectNumber: datasetsObj };
}
