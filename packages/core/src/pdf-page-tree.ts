import { VellumError } from "./errors.js";
import { attachmentFields } from "./pdf-attachment-values.js";
import { conversionMetadata, readClassicSource } from "./pdf-classic-xref.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";

export { wrapPageContentsWithOverlay } from "./pdf-edit-array.js";

import { appendPdfArrayValues } from "./pdf-edit-array.js";
import { joinPdfEdit } from "./pdf-edit-budget.js";
import type { PdfEditTrailerReader } from "./pdf-edit-trailer.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  type ParsedIndirectObject,
  splitObjectStream,
} from "./pdf-object-parser.js";
import {
  generateFreshPdfIdHex,
  intersectBoxes,
  type PdfBoxTuple,
  parseBoxEntry,
  stripPdfComments,
} from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast, decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferenceNumbers } from "./pdf-reference-scan.js";
import { PdfTraversal, resolveKidsArrayBody, resolvePagesRoot } from "./pdf-traversal.js";

export type { PdfBoxTuple };
export type PdfPageRotation = 0 | 90 | 180 | 270;

export interface InheritedResources {
  indirectObjNum: number | null;
  inlineDict: string | null;
}

export interface EditablePageEntry {
  objNum: number;
  mediaBox: PdfBoxTuple;
  cropBox: PdfBoxTuple;
  rotate: PdfPageRotation;
  inheritedResources: InheritedResources;
}

export interface EditablePdfContext {
  size: number;
  rootRef: string;
  rootNum: number;
  prevXref: number;
  infoRef?: string;
  idFirstHex?: string;
  objMap: Map<number, string>;
  pages: EditablePageEntry[];
  generations: ReadonlyMap<number, number>;
  nextId: number;
}

const ASCII_ENC = new TextEncoder();
const DEFAULT_MEDIA_BOX: PdfBoxTuple = [0, 0, 612, 792];

function normalizeRotation(raw: number): PdfPageRotation {
  const mod = ((Math.round(raw) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

/** A null /Resources entry, including indirect null, inherits its parent's resources. */
export function pageResourceValue(dict: string, objects: ReadonlyMap<number, string>) {
  const value = attachmentFields(stripPdfComments(dict).trim()).get("Resources");
  if (!value || value === "null") return;
  const ref = /^(\d+)\s+\d+\s+R$/.exec(value);
  if (ref && stripPdfComments(objects.get(Number(ref[1])) ?? "").trim() === "null") return;
  return value;
}

function extractResourcesDescriptor(
  dict: string,
  objects: ReadonlyMap<number, string>,
): InheritedResources | null {
  const value = pageResourceValue(dict, objects);
  if (!value) return null;
  const ref = /^(\d+)\s+\d+\s+R$/.exec(value);
  if (ref) return { indirectObjNum: Number(ref[1]), inlineDict: null };
  return value.startsWith("<<") ? { indirectObjNum: null, inlineDict: value } : null;
}

function parseTrailerHeader(reader: PdfEditTrailerReader, operation: string) {
  const { meta, prevXref } = reader;
  if (prevXref < 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF does not have a classic trailer/startxref.`,
    );
  }
  if (!meta.size || !meta.rootRef) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF trailer is missing /Size or /Root.`,
    );
  }
  return {
    size: meta.size,
    rootRef: meta.rootRef,
    rootNum: Number.parseInt(meta.rootRef, 10),
    prevXref,
    ...(meta.idFirstHex ? { idFirstHex: meta.idFirstHex } : {}),
  };
}

function buildObjMap(objects: ParsedIndirectObject[], initialMaxId: number) {
  const objMap = new Map<number, string>();
  let maxId = initialMaxId;
  for (const obj of objects) {
    maxId = Math.max(maxId, obj.objectNumber);
    const sp = splitObjectStream(obj.bodyBytes);
    objMap.set(
      obj.objectNumber,
      decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes).trim(),
    );
  }
  return { objMap, maxId };
}

function parseRotateEntry(dict: string): PdfPageRotation | null {
  const m = /\/Rotate\s+(-?\d+)/.exec(stripPdfComments(dict));
  return m?.[1] ? normalizeRotation(Number.parseInt(m[1], 10)) : null;
}

interface InheritedTreeState {
  mediaBox: PdfBoxTuple;
  rawCropBox: PdfBoxTuple | null;
  rotate: PdfPageRotation;
  inheritedResources: InheritedResources;
}

function walkPageTree(
  objMap: ReadonlyMap<number, string>,
  pagesRootNum: number,
): EditablePageEntry[] {
  const pages: EditablePageEntry[] = [];
  const seen = new PdfTraversal();

  const walk = (objNum: number, inherited: InheritedTreeState, depth = 1) => {
    if (!seen.enter(objNum, depth)) return;
    const dict = objMap.get(objNum);
    if (!dict) return;
    const mediaBox = parseBoxEntry(dict, "MediaBox", objMap) ?? inherited.mediaBox;
    const rawCropBox = parseBoxEntry(dict, "CropBox", objMap) ?? inherited.rawCropBox;
    const cropBox = rawCropBox ? intersectBoxes(mediaBox, rawCropBox) : mediaBox;
    const rotate = parseRotateEntry(dict) ?? inherited.rotate;
    const resources = extractResourcesDescriptor(dict, objMap) ?? inherited.inheritedResources;
    if (/\/Type\s*\/Page(?!s)\b/.test(dict)) {
      pages.push({
        objNum,
        mediaBox,
        cropBox,
        rotate,
        inheritedResources: inherited.inheritedResources,
      });
      return;
    }
    const nextInherited: InheritedTreeState = {
      mediaBox,
      rawCropBox,
      rotate,
      inheritedResources: resources,
    };
    for (const id of pdfReferenceNumbers(resolveKidsArrayBody(dict, objMap) ?? "")) {
      walk(id, nextInherited, depth + 1);
    }
  };

  walk(pagesRootNum, {
    mediaBox: DEFAULT_MEDIA_BOX,
    rawCropBox: null,
    rotate: 0,
    inheritedResources: { indirectObjNum: null, inlineDict: null },
  });
  return pages;
}

/** Throws `PAGE_OPERATION_FAILED` if `pdfBytes` is encrypted so editors never strip `/Encrypt` (#815). */
export function assertUnencryptedPdf(pdfBytes: Uint8Array, operation: string): void {
  if (hasTrailerEncryptBytes(pdfBytes) || hasPdfByteToken(pdfBytes, "/Encrypt <<")) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF is password-protected/encrypted. Decrypt it before editing.`,
    );
  }
}

/**
 * Loads a classic xref (including linearized) PDF for incremental editing, failing closed on
 * encrypted PDFs or compressed `/ObjStm` / `/XRef` streams (#797, #815, #911–#914, #932).
 */
export function loadEditablePdfContext(
  pdfBytes: Uint8Array,
  operation: string,
): EditablePdfContext {
  assertUnencryptedPdf(pdfBytes, operation);
  const mayHaveCompressed =
    hasPdfByteToken(pdfBytes, "/ObjStm") || hasPdfByteToken(pdfBytes, "/XRef");
  if (mayHaveCompressed && hasCompressedObjectOrXrefStream(decodeLatin1Fast(pdfBytes))) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF uses compressed object streams (/ObjStm) or xref streams (/XRef).`,
    );
  }
  const { reader, fields, objects } = readClassicSource(pdfBytes);
  const { infoRef } = conversionMetadata(fields, objects);
  const trailer = { ...parseTrailerHeader(reader, operation), ...(infoRef ? { infoRef } : {}) };
  const { objMap, maxId } = buildObjMap(objects, trailer.size - 1);
  const rootDict = objMap.get(trailer.rootNum);
  if (!rootDict) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: catalog object ${trailer.rootNum} is not directly accessible.`,
    );
  }
  const pagesRef = resolvePagesRoot(rootDict);
  const pages = pagesRef ? walkPageTree(objMap, pagesRef) : [];
  if (pages.length === 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: unable to resolve page tree entries.`,
    );
  }
  return {
    ...trailer,
    objMap,
    pages,
    nextId: maxId + 1,
    generations: new Map(objects.map((o) => [o.objectNumber, o.generationNumber])),
  };
}

/** Appends annotation object IDs to `/Annots`, preserving inline dicts and indirect refs (#912, #926). */
export function appendPageAnnots(
  pageDict: string,
  objMap: ReadonlyMap<number, string>,
  newAnnotIds: readonly number[],
  generations: ReadonlyMap<number, number>,
): string {
  return appendPdfArrayValues(
    pageDict,
    "Annots",
    newAnnotIds.map((id) => `${id} 0 R`),
    objMap,
    generations,
  );
}

export function editedObject(ctx: EditablePdfContext, id: number, body: string) {
  const generation = ctx.generations.get(id) ?? 0;
  return { id, generation, bytes: encodeRawLatin1(`${id} ${generation} obj\n${body}\nendobj\n`) };
}

/** Serializes a PDF stream indirect object with an accurate `/Length`. */
export function encodePdfStreamObject(id: number, dict: string, data: Uint8Array): Uint8Array {
  const cleanDict = stripBalancedPdfDictEntry(dict, "/Length").text.replace(
    />>\s*$/,
    ` /Length ${data.byteLength} >>`,
  );
  const head = encodeRawLatin1(`${id} 0 obj\n${cleanDict}\nstream\n`);
  const tail = encodeRawLatin1("\nendstream\nendobj\n");
  const out = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
  out.set(head, 0);
  out.set(data, head.byteLength);
  out.set(tail, head.byteLength + data.byteLength);
  return out;
}

/**
 * Appends a valid incremental PDF update preserving `/Info` and `/ID` (#797, #927)
 * and verifies the output page count matches the input document.
 */
export function appendIncrementalPdfUpdate(
  originalBytes: Uint8Array,
  newObjects: readonly { id: number; bytes: Uint8Array; generation?: number }[],
  nextSize: number,
  ctx: EditablePdfContext,
  operation: string,
): Uint8Array {
  const chunks: Uint8Array[] = [originalBytes];
  let offset = originalBytes.byteLength;
  const push = (buf: Uint8Array) => {
    chunks.push(buf);
    offset += buf.byteLength;
  };
  if (originalBytes[originalBytes.length - 1] !== 0x0a) push(ASCII_ENC.encode("\n"));

  const entries: { id: number; off: number; generation: number }[] = [];
  for (const obj of newObjects) {
    entries.push({ id: obj.id, off: offset, generation: obj.generation ?? 0 });
    push(obj.bytes);
  }
  entries.sort((a, b) => a.id - b.id);

  const xrefOffset = offset;
  let xref = "xref\n";
  for (let i = 0; i < entries.length; ) {
    const startId = entries[i]?.id ?? 0;
    let j = i + 1;
    while (j < entries.length && entries[j]?.id === (entries[j - 1]?.id ?? 0) + 1) j += 1;
    xref += `${startId} ${j - i}\n`;
    for (let k = i; k < j; k++) {
      xref += `${String(entries[k]?.off ?? 0).padStart(10, "0")} ${String(entries[k]?.generation ?? 0).padStart(5, "0")} n \n`;
    }
    i = j;
  }
  const infoEntry = ctx.infoRef ? ` /Info ${ctx.infoRef}` : "";
  const idEntry = ctx.idFirstHex ? ` /ID [<${ctx.idFirstHex}> <${generateFreshPdfIdHex()}>]` : "";
  xref += `trailer\n<< /Size ${nextSize} /Root ${ctx.rootRef} /Prev ${ctx.prevXref}${infoEntry}${idEntry} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  push(ASCII_ENC.encode(xref));

  const out = joinPdfEdit(chunks);
  const verifyCtx = loadEditablePdfContext(out, `verify ${operation}`);
  if (verifyCtx.pages.length !== ctx.pages.length) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Incremental ${operation} altered page count (${ctx.pages.length} -> ${verifyCtx.pages.length}).`,
    );
  }
  return out;
}
