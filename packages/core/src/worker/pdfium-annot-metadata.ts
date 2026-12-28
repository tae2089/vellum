import { isSafeAnnotationImageDataUrl } from "../annotation-image.js";
import type { Annotation, AnnotationStatus } from "../annotation-types.js";
import { formatClassicXref, parseRewriteObjects } from "../pdf-classic-xref.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import type { ExtendedAnnotPdfiumModule } from "./pdfium-annot-objects.js";
import { type PdfRectNumbers, STAMP_RECT_KEY, tiltedBounds } from "./pdfium-stamp-rect.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

export function setAnnotString(
  pdfium: PdfiumModule,
  annot: number,
  key: string,
  value: string,
): void {
  withWasmBuffers(pdfium, ({ utf8, utf16 }) => {
    const keyPtr = utf8(key, `annot key ${key}`);
    const valPtr = utf16(value, "annot utf16");
    pdfium._FPDFAnnot_SetStringValue(annot, keyPtr, valPtr);
  });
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

/** Room in `/Rect` for the tilted stamp's corners; the box itself is kept for reopening. */
function widenForTilt(pdfium: ExtendedAnnotPdfiumModule, annot: number): void {
  withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(16, "stamp rect");
    if (!pdfium._FPDFAnnot_GetRect(annot, ptr)) return;
    // FS_RECTF is left, top, right, bottom.
    const [left = 0, top = 0, right = 0, bottom = 0] = pdfium.HEAPF32.slice(
      ptr >> 2,
      (ptr >> 2) + 4,
    );
    const box: PdfRectNumbers = [left, bottom, right, top];
    const [l, b, r, t] = tiltedBounds(box);
    pdfium.HEAPF32.set([l, t, r, b], ptr >> 2);
    if (pdfium._FPDFAnnot_SetRect(annot, ptr))
      setAnnotString(pdfium, annot, STAMP_RECT_KEY, box.map((v) => v.toFixed(3)).join(" "));
  });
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
  // PDF readers display the ordinary stamp appearance. Preserve the editable
  // Vellum subtype separately without interpreting third-party stamp names.
  const { kind } = annotation;
  if (kind.type === "watermark") {
    setAnnotString(pdfium, annot, "VellumType", "Watermark");
    setAnnotString(pdfium, annot, "VellumOpacity", String(kind.opacity));
    setAnnotString(pdfium, annot, "VellumRotation", String(kind.rotationDeg));
  }
  if (kind.type === "freeText") setAnnotString(pdfium, annot, "VellumType", "FreeText");
  if (
    kind.type === "stamp" &&
    !kind.imageDataUrl &&
    /^[\x20-\x7e]*\S[\x20-\x7e]*$/.test(kind.label)
  )
    widenForTilt(pdfium, annot);
  if (kind.type === "signature" && isSafeAnnotationImageDataUrl(kind.imageDataUrl)) {
    setAnnotString(pdfium, annot, "VellumType", "Signature");
    setAnnotString(pdfium, annot, "VellumImage", kind.imageDataUrl);
  }
  if (annotation.id) setAnnotString(pdfium, annot, "NM", annotation.id);
  // An ISO /IRT link needs an indirect object. Keep the id as well so
  // detached replies can survive extraction and a subsequent PDF save.
  if (annotation.inReplyTo) setAnnotString(pdfium, annot, "VellumInReplyTo", annotation.inReplyTo);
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
  idArray: string | null;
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
  const idMatch = /\/ID\s*(\[[^\]]*\])/.exec(trailerSlice);
  return {
    size: sizeMatch ? Number.parseInt(sizeMatch[1] ?? "0", 10) : 0,
    rootRef: rootMatch ? rootMatch[1] : null,
    infoRef: infoMatch ? infoMatch[1] : null,
    idArray: idMatch ? idMatch[1] : null,
    prevStartXref,
  };
}

interface IncrementalObjUpdate {
  objNum: number;
  gen: number;
  patchedBody: string;
  content: string;
}

export interface ReplyLinkResult {
  bytes: Uint8Array;
  linkedCount: number;
  alreadyLinkedCount: number;
  unlinkedReplyIds: string[];
}

export interface ReplyLinkOptions {
  /** Rewrite objects cleanly (single occurrence per object number) for re-encryption. */
  rewriteSingleObjects?: boolean;
}

function indexObjectsByNm(pdfText: string): Map<string, ParsedPdfObj> {
  const nmToObj = new Map<string, ParsedPdfObj>();
  const objRe = /(?:^|[\r\n])(\d+)\s+(\d+)\s+obj\b([\s\S]*?)endobj/g;
  for (const m of pdfText.matchAll(objRe)) {
    const objNum = Number.parseInt(m[1] ?? "0", 10);
    const gen = Number.parseInt(m[2] ?? "0", 10);
    const body = m[3] ?? "";
    const nm = extractNmFromObj(body);
    if (nm && objNum > 0) nmToObj.set(nm, { objNum, gen, body });
  }
  return nmToObj;
}

function buildReplyUpdate(
  childObj: ParsedPdfObj,
  parentObj: ParsedPdfObj,
): IncrementalObjUpdate | null {
  const closeIdx = childObj.body.lastIndexOf(">>");
  if (closeIdx < 0) return null;
  const patchedBody =
    `${childObj.body.slice(0, closeIdx)}/IRT ${parentObj.objNum} ${parentObj.gen} R /RT /R ` +
    childObj.body.slice(closeIdx);
  return {
    objNum: childObj.objNum,
    gen: childObj.gen,
    patchedBody,
    content: `${childObj.objNum} ${childObj.gen} obj${patchedBody}endobj\n`,
  };
}

function collectReplyUpdates(
  pdfText: string,
  replies: Annotation[],
  exportableIds: ReadonlySet<string>,
): {
  updates: IncrementalObjUpdate[];
  alreadyLinkedCount: number;
  unlinkedReplyIds: string[];
} {
  const nmToObj = indexObjectsByNm(pdfText);
  const updates: IncrementalObjUpdate[] = [];
  const unlinkedReplyIds: string[] = [];
  let alreadyLinkedCount = 0;
  for (const reply of replies) {
    const parentId = reply.inReplyTo;
    if (!parentId) continue;
    const childObj = nmToObj.get(reply.id);
    if (childObj && /\/IRT\s+\d+\s+\d+\s+R\b/.test(childObj.body)) {
      alreadyLinkedCount += 1;
      continue;
    }
    const parentObj = nmToObj.get(parentId);
    const update = childObj && parentObj ? buildReplyUpdate(childObj, parentObj) : null;
    if (update) {
      updates.push(update);
    } else if (exportableIds.has(parentId)) {
      unlinkedReplyIds.push(reply.id);
    }
  }
  return {
    updates: updates.sort((a, b) => a.objNum - b.objNum),
    alreadyLinkedCount,
    unlinkedReplyIds,
  };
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
  const tailBytes = encodeRawLatin1(parts.join(""));
  const combined = new Uint8Array(pdfBytes.byteLength + tailBytes.byteLength);
  combined.set(pdfBytes, 0);
  combined.set(tailBytes, pdfBytes.byteLength);
  return combined;
}

function rewriteWithPatchedObjects(
  pdfBytes: Uint8Array,
  trailer: ReturnType<typeof parseTrailerFields>,
  updates: IncrementalObjUpdate[],
): Uint8Array {
  const parsed = parseRewriteObjects(pdfBytes);
  const byNum = new Map<number, { gen: number; body: Uint8Array }>();
  for (const obj of parsed) {
    byNum.set(obj.objectNumber, { gen: obj.generationNumber, body: obj.bodyBytes });
  }
  for (const u of updates) {
    byNum.set(u.objNum, { gen: u.gen, body: encodeRawLatin1(u.patchedBody) });
  }
  const objNums = [...byNum.keys()].sort((a, b) => a - b);
  const maxObjNum = objNums.at(-1) ?? 0;
  const header = encodeRawLatin1("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const chunks: Uint8Array[] = [header];
  const offsets = new Map<number, number>();
  const generations = new Map<number, number>();
  let cursor = header.byteLength;
  for (const num of objNums) {
    const entry = byNum.get(num);
    if (!entry) continue;
    offsets.set(num, cursor);
    generations.set(num, entry.gen);
    const prefix = encodeRawLatin1(`${num} ${entry.gen} obj\n`);
    const suffix = encodeRawLatin1("\nendobj\n");
    chunks.push(prefix, entry.body, suffix);
    cursor += prefix.byteLength + entry.body.byteLength + suffix.byteLength;
  }
  const xrefOffset = cursor;
  const infoPart = trailer.infoRef ? ` /Info ${trailer.infoRef}` : "";
  const idPart = trailer.idArray ? ` /ID ${trailer.idArray}` : "";
  const tail = encodeRawLatin1(
    `${formatClassicXref(offsets, generations)}trailer\n<< /Size ${Math.max(trailer.size, maxObjNum + 1)} /Root ${trailer.rootRef}${infoPart}${idPart} >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );
  chunks.push(tail);
  const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

/**
 * Links reply annotations via ISO PDF `/IRT <parent> 0 R /RT /R` and reports any
 * expected replies whose relationships could not be written (#559, #1561).
 */
export function linkReplyAnnotationsDetailed(
  pdfBytes: Uint8Array,
  annotations: Annotation[],
  options?: ReplyLinkOptions,
): ReplyLinkResult {
  const exportable = annotations.filter((a) => a.kind.type !== "redact");
  const exportableIds = new Set(exportable.map((a) => a.id));
  const replies = exportable.filter((a) => Boolean(a.inReplyTo));
  if (replies.length === 0) {
    return { bytes: pdfBytes, linkedCount: 0, alreadyLinkedCount: 0, unlinkedReplyIds: [] };
  }
  const pdfText = decodeRawLatin1(pdfBytes);
  const trailer = parseTrailerFields(pdfText);
  if (!trailer.rootRef || trailer.prevStartXref === null || trailer.size <= 0) {
    return {
      bytes: pdfBytes,
      linkedCount: 0,
      alreadyLinkedCount: 0,
      unlinkedReplyIds: replies
        .filter((r) => r.inReplyTo && exportableIds.has(r.inReplyTo))
        .map((r) => r.id),
    };
  }
  const { updates, alreadyLinkedCount, unlinkedReplyIds } = collectReplyUpdates(
    pdfText,
    replies,
    exportableIds,
  );
  if (updates.length === 0) {
    return { bytes: pdfBytes, linkedCount: 0, alreadyLinkedCount, unlinkedReplyIds };
  }
  const bytes = options?.rewriteSingleObjects
    ? rewriteWithPatchedObjects(pdfBytes, trailer, updates)
    : appendIncrementalUpdate(pdfBytes, trailer, updates);
  return { bytes, linkedCount: updates.length, alreadyLinkedCount, unlinkedReplyIds };
}

/**
 * Links reply annotations via ISO PDF `/IRT <parent> 0 R /RT /R` using a clean
 * incremental update because PDFium's C API does not expose `/IRT` directly (#559).
 */
export function linkReplyAnnotationsInPdf(
  pdfBytes: Uint8Array,
  annotations: Annotation[],
): Uint8Array {
  return linkReplyAnnotationsDetailed(pdfBytes, annotations).bytes;
}
