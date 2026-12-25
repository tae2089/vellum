import { VellumError } from "./errors.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8");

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

function sanitizeTagName(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_.:-]/g, "");
  return cleaned && /^[A-Za-z_]/.test(cleaned) ? cleaned : "field";
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function updateDataInner(dataInner: string, values: Record<string, string>): string {
  let out = dataInner;
  const additions: string[] = [];
  for (const [rawKey, rawVal] of Object.entries(values)) {
    const key = sanitizeTagName(rawKey);
    const escapedVal = escapeXmlText(rawVal);
    const pairRe = new RegExp(`<${escapeRegExp(key)}(\\b[^>]*)>[\\s\\S]*?</${escapeRegExp(key)}>`);
    const selfRe = new RegExp(`<${escapeRegExp(key)}(\\b[^>]*)/\\s*>`);
    if (pairRe.test(out)) {
      out = out.replace(pairRe, `<${key}$1>${escapedVal}</${key}>`);
    } else if (selfRe.test(out)) {
      out = out.replace(selfRe, `<${key}>${escapedVal}</${key}>`);
    } else {
      additions.push(`<${key}>${escapedVal}</${key}>`);
    }
  }
  return additions.length > 0 ? `${out}${additions.join("")}` : out;
}

/**
 * Updates leaf field values inside `<xfa:data>` / `<data>` with strict XML escaping
 * while preserving surrounding XFA `<template>` and `<config>` XML (#742).
 */
export function updateXfaDatasetsXml(xfaXml: string, values: Record<string, string>): string {
  const dataRe = /<((?:xfa:)?data\b[^>]*)>([\s\S]*?)<\/((?:xfa:)?data)>/i;
  const match = dataRe.exec(xfaXml);
  if (match?.[1] && match[3]) {
    const inner = updateDataInner(match[2] ?? "", values);
    return xfaXml.replace(dataRe, `<${match[1]}>${inner}</${match[3]}>`);
  }
  const inserted = updateDataInner("", values);
  const block = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data>${inserted}</xfa:data></xfa:datasets>`;
  if (/<\/xdp:xdp>/i.test(xfaXml)) {
    return xfaXml.replace(/<\/xdp:xdp>/i, `${block}</xdp:xdp>`);
  }
  return `${xfaXml}${block}`;
}

function findXfaDatasetsObjNum(pdfBytes: Uint8Array): number | null {
  const objects = parseIndirectObjects(pdfBytes);
  const dictMap = new Map<number, string>();
  for (const o of objects) {
    const sp = splitObjectStream(o.bodyBytes);
    dictMap.set(
      o.objectNumber,
      decodeLatin1Fast(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes),
    );
  }
  for (const dict of dictMap.values()) {
    const arrMatch = /\/XFA\s*\[([^\]]*)\]/.exec(dict);
    if (arrMatch?.[1]) {
      const dsRef = /\(datasets\)\s+(\d+)\s+\d+\s+R/i.exec(arrMatch[1])?.[1];
      if (dsRef) return Number.parseInt(dsRef, 10);
      const anyRef = /(\d+)\s+\d+\s+R/.exec(arrMatch[1])?.[1];
      if (anyRef) return Number.parseInt(anyRef, 10);
    }
    const singleRef = /\/XFA\s+(\d+)\s+\d+\s+R/.exec(dict)?.[1];
    if (singleRef) return Number.parseInt(singleRef, 10);
  }
  return null;
}

/** Extracts the UTF-8 XML payload of the primary `/XFA` (or `datasets`) stream in a PDF (#742). */
export function extractXfaXmlFromPdf(pdfBytes: Uint8Array): string | null {
  const targetNum = findXfaDatasetsObjNum(pdfBytes);
  if (targetNum === null) return null;
  const obj = parseIndirectObjects(pdfBytes).find((o) => o.objectNumber === targetNum);
  if (!obj) return null;
  const sp = splitObjectStream(obj.bodyBytes);
  if (!sp) return null;
  return utf8Dec.decode(obj.bodyBytes.subarray(sp.dataStart, sp.dataEnd));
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
  const size = Math.max(objNum + 1, Number.parseInt(/\/Size\s+(\d+)/.exec(slice)?.[1] ?? "0", 10));
  const rootRef = /\/Root\s+(\d+\s+\d+\s+R)/.exec(slice)?.[1] ?? "1 0 R";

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
  const trailer = `xref\n${objNum} 1\n${String(objOffset).padStart(10, "0")} 00000 n \ntrailer\n<< /Size ${size} /Root ${rootRef}${prevPart} >>\nstartxref\n${xrefOff}\n%%EOF\n`;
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
 * incremental PDF update so reloading with `detectXfaInPdf` preserves edits (#742).
 */
export function saveXfaValuesToPdf(
  pdfBytes: Uint8Array,
  values: Record<string, string>,
): SaveXfaValuesResult {
  const targetNum = findXfaDatasetsObjNum(pdfBytes);
  if (targetNum === null) {
    throw new VellumError("PAGE_OPERATION_FAILED", "No /XFA datasets stream found in PDF.");
  }
  const currentXml = extractXfaXmlFromPdf(pdfBytes);
  if (currentXml === null) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unable to read /XFA XML stream payload.");
  }
  const updatedXml = updateXfaDatasetsXml(currentXml, values);
  const bytes = appendUpdatedXfaStream(pdfBytes, targetNum, utf8Enc.encode(updatedXml));
  return { bytes, updatedXml, updatedObjectNumber: targetNum };
}
