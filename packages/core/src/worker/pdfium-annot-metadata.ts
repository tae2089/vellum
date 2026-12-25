import type { Annotation, AnnotationStatus } from "../annotation-types.js";
import { decodeRawLatin1 } from "../pdf-raw-latin1.js";
import { allocUtf16, type ExtendedAnnotPdfiumModule } from "./pdfium-annot-objects.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { checkedMalloc } from "./wasm-memory.js";

const utf8Encoder = new TextEncoder();

function setAnnotString(pdfium: PdfiumModule, annot: number, key: string, value: string): void {
  const keyBytes = utf8Encoder.encode(key);
  const keyPtr = checkedMalloc(pdfium, keyBytes.byteLength + 1, `annot key ${key}`);
  pdfium.HEAPU8.set(keyBytes, keyPtr);
  pdfium.HEAPU8[keyPtr + keyBytes.byteLength] = 0;
  const valPtr = allocUtf16(pdfium, value);
  try {
    pdfium._FPDFAnnot_SetStringValue(annot, keyPtr, valPtr);
  } finally {
    pdfium._free(keyPtr);
    pdfium._free(valPtr);
  }
}

export function toPdfDateString(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("D:")) return trimmed;
  const d = new Date(trimmed);
  if (!Number.isNaN(d.getTime())) {
    const p = (n: number) => String(n).padStart(2, "0");
    return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  }
  const digits = trimmed.replaceAll(/\D/g, "");
  return digits.length >= 14 ? `D:${digits.slice(0, 14)}Z` : trimmed;
}

function statusToPdfState(status: AnnotationStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

/**
 * Writes ISO-standard annotation metadata (`/NM`, `/T`, `/CreationDate`, `/M`,
 * `/StateModel`, `/State`) via PDFium so exported PDFs preserve author (incl. Korean),
 * timestamps, and review status (#559).
 */
export function writeAnnotationMetadata(
  pdfium: ExtendedAnnotPdfiumModule,
  annot: number,
  annotation: Annotation,
): void {
  if (annotation.id) setAnnotString(pdfium, annot, "NM", annotation.id);
  if (annotation.author) setAnnotString(pdfium, annot, "T", annotation.author);
  if (annotation.createdAt?.trim()) {
    const pdfDate = toPdfDateString(annotation.createdAt);
    setAnnotString(pdfium, annot, "CreationDate", pdfDate);
    setAnnotString(pdfium, annot, "M", pdfDate);
  }
  if (annotation.status) {
    setAnnotString(pdfium, annot, "StateModel", "Review");
    setAnnotString(pdfium, annot, "State", statusToPdfState(annotation.status));
  }
}

function decodeHexPdfString(hexRaw: string): string {
  const hex = hexRaw.replaceAll(/\s+/g, "");
  const bytes: number[] = [];
  for (let i = 0; i + 1 < hex.length; i += 2) {
    bytes.push(Number.parseInt(hex.slice(i, i + 2), 16));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return decodeRawLatin1(new Uint8Array(bytes));
}

function decodeLiteralPdfString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else out += next;
    } else {
      out += ch;
    }
  }
  return out;
}

function extractNmFromObj(objBody: string): string | null {
  const hexMatch = /\/NM\s*<([0-9A-Fa-f\s]*)>/.exec(objBody);
  if (hexMatch) return decodeHexPdfString(hexMatch[1] ?? "");
  const litMatch = /\/NM\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/.exec(objBody);
  if (litMatch) return decodeLiteralPdfString(litMatch[1] ?? "");
  return null;
}

interface ParsedPdfObj {
  objNum: number;
  gen: number;
  body: string;
}

function parseTrailerFields(pdfText: string): {
  size: number;
  rootRef: string | null;
  infoRef: string | null;
  prevStartXref: number | null;
} {
  const sxMatches = [...pdfText.matchAll(/startxref\s+(\d+)\s+%%EOF/g)];
  const lastSx = sxMatches.at(-1);
  const prevStartXref = lastSx ? Number.parseInt(lastSx[1] ?? "0", 10) : null;
  const trailerIdx = pdfText.lastIndexOf("trailer");
  const trailerSlice = trailerIdx >= 0 ? pdfText.slice(trailerIdx) : "";
  const sizeMatch = /\/Size\s+(\d+)/.exec(trailerSlice);
  const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(trailerSlice);
  const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(trailerSlice);
  return {
    size: sizeMatch ? Number.parseInt(sizeMatch[1] ?? "0", 10) : 0,
    rootRef: rootMatch ? rootMatch[1] : null,
    infoRef: infoMatch ? infoMatch[1] : null,
    prevStartXref,
  };
}

interface IncrementalObjUpdate {
  objNum: number;
  gen: number;
  content: string;
}

function collectReplyUpdates(pdfText: string, replies: Annotation[]): IncrementalObjUpdate[] {
  const nmToObj = new Map<string, ParsedPdfObj>();
  const objRe = /(?:^|[\r\n])(\d+)\s+(\d+)\s+obj\b([\s\S]*?)endobj/g;
  for (const m of pdfText.matchAll(objRe)) {
    const objNum = Number.parseInt(m[1] ?? "0", 10);
    const gen = Number.parseInt(m[2] ?? "0", 10);
    const body = m[3] ?? "";
    const nm = extractNmFromObj(body);
    if (nm && objNum > 0) nmToObj.set(nm, { objNum, gen, body });
  }
  const updates: IncrementalObjUpdate[] = [];
  for (const reply of replies) {
    const childObj = nmToObj.get(reply.id);
    const parentObj = reply.inReplyTo ? nmToObj.get(reply.inReplyTo) : undefined;
    if (!childObj || !parentObj || /\/IRT\s+\d+\s+\d+\s+R\b/.test(childObj.body)) continue;
    const closeIdx = childObj.body.lastIndexOf(">>");
    if (closeIdx < 0) continue;
    const patchedBody =
      `${childObj.body.slice(0, closeIdx)}/IRT ${parentObj.objNum} ${parentObj.gen} R /RT /R ` +
      childObj.body.slice(closeIdx);
    updates.push({
      objNum: childObj.objNum,
      gen: childObj.gen,
      content: `${childObj.objNum} ${childObj.gen} obj${patchedBody}endobj\n`,
    });
  }
  return updates.sort((a, b) => a.objNum - b.objNum);
}

function appendIncrementalUpdate(
  pdfBytes: Uint8Array,
  trailer: ReturnType<typeof parseTrailerFields>,
  updates: IncrementalObjUpdate[],
): Uint8Array {
  const parts: string[] = [];
  let cursor = pdfBytes.byteLength;
  if (pdfBytes[pdfBytes.byteLength - 1] !== 0x0a) {
    parts.push("\n");
    cursor += 1;
  }
  const offsets: Array<{ objNum: number; gen: number; offset: number }> = [];
  for (const u of updates) {
    offsets.push({ objNum: u.objNum, gen: u.gen, offset: cursor });
    parts.push(u.content);
    cursor += u.content.length;
  }
  const xrefOffset = cursor;
  parts.push("xref\n");
  for (const entry of offsets) {
    parts.push(
      `${entry.objNum} 1\n${String(entry.offset).padStart(10, "0")} ${String(entry.gen).padStart(5, "0")} n \n`,
    );
  }
  const infoPart = trailer.infoRef ? ` /Info ${trailer.infoRef}` : "";
  parts.push(
    `trailer\n<< /Size ${trailer.size} /Root ${trailer.rootRef}${infoPart} /Prev ${trailer.prevStartXref} >>\n`,
  );
  parts.push(`startxref\n${xrefOffset}\n%%EOF\n`);
  const tailStr = parts.join("");
  const tailBytes = new Uint8Array(tailStr.length);
  for (let i = 0; i < tailStr.length; i++) tailBytes[i] = tailStr.charCodeAt(i) & 0xff;
  const combined = new Uint8Array(pdfBytes.byteLength + tailBytes.byteLength);
  combined.set(pdfBytes, 0);
  combined.set(tailBytes, pdfBytes.byteLength);
  return combined;
}

/**
 * Links reply annotations via ISO PDF `/IRT <parent> 0 R /RT /R` using a clean
 * incremental update because PDFium's C API does not expose `/IRT` directly (#559).
 */
export function linkReplyAnnotationsInPdf(
  pdfBytes: Uint8Array,
  annotations: Annotation[],
): Uint8Array {
  const replies = annotations.filter((a) => a.inReplyTo && a.kind.type !== "redact");
  if (replies.length === 0) return pdfBytes;
  const pdfText = decodeRawLatin1(pdfBytes);
  const trailer = parseTrailerFields(pdfText);
  if (!trailer.rootRef || trailer.prevStartXref === null || trailer.size <= 0) return pdfBytes;
  const updates = collectReplyUpdates(pdfText, replies);
  return updates.length > 0 ? appendIncrementalUpdate(pdfBytes, trailer, updates) : pdfBytes;
}
