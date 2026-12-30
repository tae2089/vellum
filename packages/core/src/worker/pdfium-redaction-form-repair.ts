import { VellumError } from "../errors.js";
import { formatClassicXref } from "../pdf-classic-xref.js";
import { scanPdfDictEntries, stripBalancedPdfDictEntry } from "../pdf-dict-strip.js";
import {
  findDictionaryEnd,
  parseIndirectObjects,
  splitObjectStream,
} from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import { resolveLatestPdfTrailer } from "../pdf-trailer-resolve.js";
import { loadPdfBytesHandle, savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

function splitDictAndStream(bodyBytes: Uint8Array): { dict: string; stream: Uint8Array } | null {
  const sp = splitObjectStream(bodyBytes);
  if (!sp) return null;
  return {
    dict: decodeRawLatin1(bodyBytes.subarray(0, sp.dictEnd)).trim(),
    stream: bodyBytes.subarray(sp.dataStart, sp.dataEnd),
  };
}

function extractFilterEntry(dict: string): string | null {
  const entry = scanPdfDictEntries(dict).find((e) => e.decodedKey === "/Filter");
  return entry ? `${entry.key} ${dict.slice(entry.valueStart, entry.valueEnd).trim()}` : null;
}

function appendDictEntry(dict: string, entry: string): string {
  const end = findDictionaryEnd(encodeRawLatin1(dict), 0);
  if (end < 2) return dict;
  const closeIdx = end - 2;
  return `${dict.slice(0, closeIdx)} ${entry} ${dict.slice(closeIdx)}`;
}

function buildFormBody(
  formDict: string,
  newStream: Uint8Array,
  newFilter: string | null,
): Uint8Array {
  let updated = stripBalancedPdfDictEntry(formDict, "/Contents").text;
  updated = stripBalancedPdfDictEntry(updated, "/Filter").text;
  updated = stripBalancedPdfDictEntry(updated, "/Length").text;
  updated = stripBalancedPdfDictEntry(updated, "/DecodeParms").text;
  if (newFilter) updated = appendDictEntry(updated, newFilter);
  updated = appendDictEntry(updated, `/Length ${newStream.byteLength}`);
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
  const generations = new Map<number, number>();
  for (const obj of objects) {
    offsets.set(obj.objectNumber, offset);
    generations.set(obj.objectNumber, obj.generationNumber);
    const head = encodeRawLatin1(`${obj.objectNumber} ${obj.generationNumber} obj\n`);
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(head, obj.bodyBytes, tail);
    offset += head.byteLength + obj.bodyBytes.byteLength + tail.byteLength;
  }
  const xrefOffset = offset;
  const infoPart = infoNum !== null ? ` /Info ${infoNum} ${generations.get(infoNum) ?? 0} R` : "";
  const rootRef = `${rootNum} ${generations.get(rootNum) ?? 0} R`;
  chunks.push(
    encodeRawLatin1(
      `${formatClassicXref(offsets, generations)}trailer\n<< /Size ${maxObj + 1} /Root ${rootRef}${infoPart} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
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
    if (!parts) continue;
    const entries = scanPdfDictEntries(parts.dict);
    const isForm = entries.some(
      (e) =>
        e.decodedKey === "/Subtype" &&
        parts.dict.slice(e.valueStart, e.valueEnd).trim() === "/Form",
    );
    if (!isForm) continue;
    const contentsEntry = entries.find((e) => e.decodedKey === "/Contents");
    const match = contentsEntry
      ? /^(\d+)\s+\d+\s+R\b/.exec(
          parts.dict.slice(contentsEntry.valueStart, contentsEntry.valueEnd).trim(),
        )
      : null;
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
  const trailer = resolveLatestPdfTrailer(bytes);
  if (
    !/\/Subtype\s*\/Form\b/.test(raw) ||
    !/\/Contents\s+\d+\s+\d+\s+R\b/.test(raw) ||
    trailer?.encrypted
  ) {
    return { bytes, repairedCount: 0 };
  }
  const parsed = parseIndirectObjects(bytes);
  const { replacements, dropNums } = collectFormContentReplacements(parsed);
  if (replacements.size === 0) return { bytes, repairedCount: 0 };
  const rootNum = trailer?.rootObjNum ?? 0;
  if (!rootNum) return { bytes, repairedCount: 0 };
  const infoNum = trailer?.infoObjNum ?? null;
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
