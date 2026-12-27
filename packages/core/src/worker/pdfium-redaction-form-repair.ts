import { VellumError } from "../errors.js";
import { parseIndirectObjects } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { loadPdfBytesHandle, savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const STREAM_MARKER = encodeRawLatin1("stream");
const ENDSTREAM_MARKER = encodeRawLatin1("endstream");

function findBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function splitDictAndStream(bodyBytes: Uint8Array): { dict: string; stream: Uint8Array } | null {
  const sIdx = findBytes(bodyBytes, STREAM_MARKER);
  if (sIdx < 0) return null;
  let dataStart = sIdx + STREAM_MARKER.length;
  if (bodyBytes[dataStart] === 0x0d && bodyBytes[dataStart + 1] === 0x0a) dataStart += 2;
  else if (bodyBytes[dataStart] === 0x0a || bodyBytes[dataStart] === 0x0d) dataStart += 1;
  else return null;
  const eIdx = findBytes(bodyBytes, ENDSTREAM_MARKER, dataStart);
  if (eIdx < 0) return null;
  let dataEnd = eIdx;
  if (dataEnd >= 2 && bodyBytes[dataEnd - 2] === 0x0d && bodyBytes[dataEnd - 1] === 0x0a) {
    dataEnd -= 2;
  } else if (dataEnd >= 1 && (bodyBytes[dataEnd - 1] === 0x0a || bodyBytes[dataEnd - 1] === 0x0d)) {
    dataEnd -= 1;
  }
  return {
    dict: decodeRawLatin1(bodyBytes.subarray(0, sIdx)).trim(),
    stream: bodyBytes.subarray(dataStart, dataEnd),
  };
}

function extractFilterEntry(dict: string): string | null {
  const match = /\/Filter\s*(?:\[[^\]]*\]|\/[^\s/<>[\]]+)/.exec(dict);
  return match ? match[0] : null;
}

function updateDictEntry(dict: string, key: string, replacement: string | null): string {
  const re = new RegExp(
    `\\/${key}\\s*(?:\\[[^\\]]*\\]|\\d+\\s+\\d+\\s+R|\\/[^\\s/<>\\[\\]]+|\\d+)`,
  );
  if (re.test(dict)) {
    return replacement ? dict.replace(re, replacement) : dict.replace(re, "");
  }
  if (!replacement) return dict;
  const closeIdx = dict.lastIndexOf(">>");
  if (closeIdx < 0) return dict;
  return `${dict.slice(0, closeIdx)}${replacement} ${dict.slice(closeIdx)}`;
}

function buildFormBody(
  formDict: string,
  newStream: Uint8Array,
  newFilter: string | null,
): Uint8Array {
  let updated = formDict.replace(/\/Contents\s+\d+\s+\d+\s+R\b/g, "");
  updated = updateDictEntry(updated, "Filter", newFilter);
  updated = updateDictEntry(updated, "Length", `/Length ${newStream.byteLength}`);
  updated = updateDictEntry(updated, "DecodeParms", null);
  const head = encodeRawLatin1(`${updated}\nstream\n`);
  const tail = encodeRawLatin1("\nendstream");
  const out = new Uint8Array(head.byteLength + newStream.byteLength + tail.byteLength);
  out.set(head, 0);
  out.set(newStream, head.byteLength);
  out.set(tail, head.byteLength + newStream.byteLength);
  return out;
}

function rebuildPdf(
  objects: ReadonlyArray<{ objectNumber: number; generationNumber: number; bodyBytes: Uint8Array }>,
  rootNum: number,
  infoNum: number | null,
): Uint8Array {
  const header = encodeRawLatin1("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
  const chunks: Uint8Array[] = [header];
  let offset = header.byteLength;
  const maxObj = objects.reduce((m, o) => Math.max(m, o.objectNumber), 0);
  const offsets = new Map<number, number>();
  for (const obj of objects) {
    offsets.set(obj.objectNumber, offset);
    const head = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(head, obj.bodyBytes, tail);
    offset += head.byteLength + obj.bodyBytes.byteLength + tail.byteLength;
  }
  const xrefOffset = offset;
  const lines = [`xref\n0 ${maxObj + 1}\n0000000000 65535 f \n`];
  for (let n = 1; n <= maxObj; n++) {
    const off = offsets.get(n);
    lines.push(
      off !== undefined ? `${String(off).padStart(10, "0")} 00000 n \n` : "0000000000 65535 f \n",
    );
  }
  const infoPart = infoNum !== null ? ` /Info ${infoNum} 0 R` : "";
  lines.push(
    `trailer\n<< /Size ${maxObj + 1} /Root ${rootNum} 0 R${infoPart} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  chunks.push(encodeRawLatin1(lines.join("")));
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const result = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.byteLength;
  }
  return result;
}

function collectFormContentReplacements(
  parsed: ReadonlyArray<{ objectNumber: number; generationNumber: number; bodyBytes: Uint8Array }>,
): { replacements: Map<number, Uint8Array>; dropNums: Set<number> } {
  const byNum = new Map(parsed.map((o) => [o.objectNumber, o]));
  const dropNums = new Set<number>();
  const replacements = new Map<number, Uint8Array>();
  for (const obj of parsed) {
    const parts = splitDictAndStream(obj.bodyBytes);
    if (!parts || !/\/Subtype\s*\/Form\b/.test(parts.dict)) continue;
    const match = /\/Contents\s+(\d+)\s+\d+\s+R\b/.exec(parts.dict);
    if (!match) continue;
    const contentNum = Number.parseInt(match[1] ?? "0", 10);
    const contentObj = byNum.get(contentNum);
    const contentParts = contentObj ? splitDictAndStream(contentObj.bodyBytes) : null;
    if (!contentParts) continue;
    replacements.set(
      obj.objectNumber,
      buildFormBody(parts.dict, contentParts.stream, extractFilterEntry(contentParts.dict)),
    );
    dropNums.add(contentNum);
  }
  return { replacements, dropNums };
}

/**
 * Works around an upstream PDFium bug where `FPDFFormObj_RemoveObject` + `FPDFPage_GenerateContent`
 * writes the redacted stream to a `/Contents N 0 R` entry on a `/Subtype /Form` XObject dictionary
 * while leaving the original unredacted stream body intact inside the Form XObject (#878, #1336).
 */
export function repairFormXObjectContents(bytes: Uint8Array): {
  bytes: Uint8Array;
  repairedCount: number;
} {
  if (bytes.byteLength === 0) return { bytes, repairedCount: 0 };
  const raw = decodeRawLatin1(bytes);
  if (
    !/\/Subtype\s*\/Form\b/.test(raw) ||
    !/\/Contents\s+\d+\s+\d+\s+R\b/.test(raw) ||
    /\/Encrypt\b/.test(raw)
  ) {
    return { bytes, repairedCount: 0 };
  }
  const parsed = parseIndirectObjects(bytes);
  const { replacements, dropNums } = collectFormContentReplacements(parsed);
  if (replacements.size === 0) return { bytes, repairedCount: 0 };
  const rootMatch = /\/Root\s+(\d+)\s+\d+\s+R\b/.exec(raw);
  if (!rootMatch) return { bytes, repairedCount: 0 };
  const rootNum = Number.parseInt(rootMatch[1] ?? "0", 10);
  const infoMatch = /\/Info\s+(\d+)\s+\d+\s+R\b/.exec(raw);
  const infoNum = infoMatch ? Number.parseInt(infoMatch[1] ?? "0", 10) : null;
  const nextObjects = parsed.map((o) => {
    const rep = replacements.get(o.objectNumber);
    if (rep) return { ...o, bodyBytes: rep };
    if (dropNums.has(o.objectNumber)) return { ...o, bodyBytes: encodeRawLatin1("null") };
    return o;
  });
  return {
    bytes: rebuildPdf(nextObjects, rootNum, infoNum),
    repairedCount: replacements.size,
  };
}

/**
 * Checks saved PDF bytes for PDFium's `/Subtype /Form` `/Contents` bug; if found, repairs the
 * Form XObject streams and replaces the affected pages inside `docHandle` so both in-memory
 * rendering and future `FPDF_SaveAsCopy` calls are permanently redacted (#878, #1336).
 */
export function repairDocFormContentsIfNeeded(
  pdfium: PdfiumModule,
  docHandle: number,
  pageIndices: readonly number[],
  password?: string,
): Uint8Array {
  const initialSaved = new Uint8Array(savePdfDocument(pdfium, docHandle));
  const repaired = repairFormXObjectContents(initialSaved);
  if (repaired.repairedCount === 0) return initialSaved;
  if (
    typeof pdfium._FPDF_ImportPagesByIndex !== "function" ||
    typeof pdfium._FPDFPage_Delete !== "function"
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Redaction repair failed: PDFium page import APIs are unavailable to sanitize Form XObject streams.",
    );
  }
  const loaded = loadPdfBytesHandle(pdfium, repaired.bytes, password);
  const idxPtr = checkedMalloc(pdfium, 4, "form repair page index");
  try {
    const sorted = [...new Set(pageIndices)].sort((a, b) => a - b);
    for (const pageIndex of sorted) {
      pdfium.HEAP32[idxPtr >> 2] = pageIndex;
      if (!pdfium._FPDF_ImportPagesByIndex(docHandle, loaded.docHandle, idxPtr, 1, pageIndex)) {
        throw new VellumError(
          "PAGE_OPERATION_FAILED",
          `Redaction repair failed while importing sanitized page ${pageIndex + 1}.`,
          { details: { pageIndex } },
        );
      }
      pdfium._FPDFPage_Delete(docHandle, pageIndex + 1);
    }
  } finally {
    pdfium._free(idxPtr);
    pdfium._FPDF_CloseDocument(loaded.docHandle);
    pdfium._free(loaded.dataPtr);
  }
  return new Uint8Array(savePdfDocument(pdfium, docHandle));
}
