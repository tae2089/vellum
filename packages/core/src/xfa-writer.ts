import { VellumError } from "./errors.js";
import { zlibInflateSync } from "./pdf-flate-inflate.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import {
  extractBalancedArrayInner,
  extractFirstTrailerIdHex,
  generateFreshPdfIdHex,
  mergeTrailerMeta,
  type TrailerMeta,
} from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferencePairs } from "./pdf-reference-scan.js";
import {
  assertValidXmlText,
  assertWellFormedXml,
  findExactTagSpans,
  findFirstDataElementSpan,
  hasChildXmlElement,
  validateTagName,
} from "./xfa-xml-scan.js";

export { assertWellFormedXml };

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8");
const MAX_XFA_INFLATE_BYTES = 32 * 1024 * 1024;

export interface SaveXfaValuesResult {
  bytes: Uint8Array;
  updatedXml: string;
  updatedObjectNumber: number;
}

function escapeXmlText(value: string): string {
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
      if (!span.selfClosing) {
        const closeTagLen = `</${key}>`.length;
        const innerSlice = out.slice(
          span.openTagEnd,
          Math.max(span.openTagEnd, span.end - closeTagLen),
        );
        if (hasChildXmlElement(innerSlice)) {
          throw new VellumError(
            "PAGE_OPERATION_FAILED",
            `Cannot overwrite XFA group field "${key}" that contains child elements.`,
          );
        }
      }
      const replacement = span.selfClosing
        ? buildSelfClosingWithValue(out.slice(span.start, span.end), key, escapedVal)
        : `${out.slice(span.start, span.openTagEnd)}${escapedVal}</${key}>`;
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
    const closeLen = `</${dataSpan.tag}>`.length;
    const openTag = xfaXml.slice(dataSpan.start, dataSpan.openTagEnd);
    const innerRaw = xfaXml.slice(dataSpan.openTagEnd, dataSpan.end - closeLen);
    const inner = updateDataInner(innerRaw, values);
    const updated = `${openTag}${inner}</${dataSpan.tag}>`;
    return xfaXml.slice(0, dataSpan.start) + updated + xfaXml.slice(dataSpan.end);
  }

  const inserted = updateDataInner("", values);
  const block = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data>${inserted}</xfa:data></xfa:datasets>`;
  const closeXdp = /<\/xdp:xdp>/i.exec(xfaXml);
  if (closeXdp && closeXdp.index !== undefined) {
    return xfaXml.slice(0, closeXdp.index) + block + xfaXml.slice(closeXdp.index);
  }
  return `${xfaXml}${block}`;
}

function parseFilterList(dict: string): string[] {
  const arr = /\/Filter\s*\[([^\]]*)\]/.exec(dict)?.[1];
  if (arr !== undefined) return [...arr.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1] ?? "");
  const single = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(dict)?.[1];
  return single ? [single] : [];
}

function decodeXfaStreamBytes(dict: string, rawBytes: Uint8Array): string {
  const filters = parseFilterList(dict);
  if (filters.length === 0) return utf8Dec.decode(rawBytes);
  if (filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl")) {
    const inflated = zlibInflateSync(rawBytes, MAX_XFA_INFLATE_BYTES);
    if (!inflated) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to decompress FlateDecode /XFA stream.",
      );
    }
    return utf8Dec.decode(inflated);
  }
  throw new VellumError(
    "PAGE_OPERATION_FAILED",
    `Unsupported /XFA stream filter: /${filters.join(", /")}.`,
  );
}

function findXfaStreamObjNums(pdfBytes: Uint8Array): {
  datasetsObj: number | null;
  allObjs: number[];
} {
  const objects = parseIndirectObjects(pdfBytes);
  for (const o of objects) {
    const sp = splitObjectStream(o.bodyBytes);
    const dict = decodeLatin1Fast(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes);
    const arrMatch = /\/XFA\s*\[/.exec(dict);
    if (arrMatch) {
      const array = extractBalancedArrayInner(dict, arrMatch.index + arrMatch[0].length - 1);
      if (!array) continue;
      const allObjs: number[] = [];
      let datasetsObj: number | undefined;
      for (const { key, objectNumber } of pdfReferencePairs(array.inner)) {
        allObjs.push(objectNumber);
        if (key.toLowerCase() === "(datasets)") datasetsObj ??= objectNumber;
      }
      return { datasetsObj: datasetsObj ?? allObjs[0] ?? null, allObjs };
    }
    const singleRef = /\/XFA\s+(\d+)\s+\d+\s+R/.exec(dict)?.[1];
    if (singleRef) {
      const num = Number.parseInt(singleRef, 10);
      return { datasetsObj: num, allObjs: [num] };
    }
  }
  return { datasetsObj: null, allObjs: [] };
}

function readXfaPacketXml(
  objects: ReturnType<typeof parseIndirectObjects>,
  targetNum: number,
): string | null {
  let obj: (typeof objects)[number] | undefined;
  for (const candidate of objects) {
    if (candidate.objectNumber === targetNum) obj = candidate;
  }
  if (!obj) return null;
  const sp = splitObjectStream(obj.bodyBytes);
  if (!sp) return null;
  const dict = decodeLatin1Fast(obj.bodyBytes.subarray(0, sp.dictEnd));
  const raw = obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd);
  return decodeXfaStreamBytes(dict, raw);
}

/** Extracts the UTF-8 XML payload of the primary `/XFA` (or `datasets`) stream (#742, #800). */
export function extractXfaXmlFromPdf(pdfBytes: Uint8Array): string | null {
  const { datasetsObj } = findXfaStreamObjNums(pdfBytes);
  if (datasetsObj === null) return null;
  return readXfaPacketXml(parseIndirectObjects(pdfBytes), datasetsObj);
}

/** Extracts and concatenates all `/XFA` packet streams (template, datasets, etc.) (#800, #823). */
export function extractAllXfaXmlFromPdf(pdfBytes: Uint8Array): string | null {
  const { allObjs } = findXfaStreamObjNums(pdfBytes);
  if (allObjs.length === 0) return null;
  const objects = parseIndirectObjects(pdfBytes);
  const parts: string[] = [];
  for (const objNum of allObjs) {
    const xml = readXfaPacketXml(objects, objNum);
    if (xml) parts.push(xml);
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function appendUpdatedXfaStream(
  pdfBytes: Uint8Array,
  objNum: number,
  xmlBytes: Uint8Array,
): Uint8Array {
  const tail = decodeTrailerTail(pdfBytes);
  let prevXref = -1;
  const re = /startxref\s+(\d+)/g;
  let m = re.exec(tail);
  while (m) {
    prevXref = Number.parseInt(m[1] ?? "-1", 10);
    m = re.exec(tail);
  }
  const tIdx = tail.lastIndexOf("trailer");
  const slice = tIdx >= 0 ? tail.slice(tIdx) : tail;
  const meta: TrailerMeta = {};
  mergeTrailerMeta(meta, slice);
  const idFirstHex = meta.idFirstHex ?? extractFirstTrailerIdHex(slice);
  const size = Math.max(objNum + 1, meta.size ?? 0);
  const rootRef = meta.rootRef ?? "1 0 R";

  const chunks: Uint8Array[] = [pdfBytes];
  let offset = pdfBytes.byteLength;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.byteLength;
  };
  if (pdfBytes[pdfBytes.length - 1] !== 0x0a) push(utf8Enc.encode("\n"));

  const objOffset = offset;
  push(encodeRawLatin1(`${objNum} 0 obj\n<< /Length ${xmlBytes.byteLength} >>\nstream\n`));
  push(xmlBytes);
  push(encodeRawLatin1("\nendstream\nendobj\n"));

  const xrefOff = offset;
  const prevPart = prevXref >= 0 ? ` /Prev ${prevXref}` : "";
  const infoPart = meta.infoRef ? ` /Info ${meta.infoRef}` : "";
  const idPart = idFirstHex ? ` /ID [<${idFirstHex}> <${generateFreshPdfIdHex()}>]` : "";
  const trailer = `xref\n${objNum} 1\n${String(objOffset).padStart(10, "0")} 00000 n \ntrailer\n<< /Size ${size} /Root ${rootRef}${prevPart}${infoPart}${idPart} >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  push(utf8Enc.encode(trailer));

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
  const { datasetsObj } = findXfaStreamObjNums(pdfBytes);
  if (datasetsObj === null) {
    throw new VellumError("PAGE_OPERATION_FAILED", "No /XFA datasets stream found in PDF.");
  }
  const currentXml = readXfaPacketXml(parseIndirectObjects(pdfBytes), datasetsObj);
  if (currentXml === null) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unable to read /XFA XML stream payload.");
  }
  const updatedXml = updateXfaDatasetsXml(currentXml, values);
  assertWellFormedXml(updatedXml);
  const bytes = appendUpdatedXfaStream(pdfBytes, datasetsObj, utf8Enc.encode(updatedXml));
  return { bytes, updatedXml, updatedObjectNumber: datasetsObj };
}
