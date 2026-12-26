import { VellumError } from "./errors.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import {
  extractBalancedDictSpan,
  generateFreshPdfIdHex,
  intersectBoxes,
  mergeTrailerMeta,
  type PdfBoxTuple,
  parseBoxEntry,
  resolveArrayInner,
  scanTrailerDictsIntoMeta,
  stripPdfComments,
  type TrailerMeta,
} from "./pdf-page-tree-parse.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferenceStrings } from "./pdf-reference-scan.js";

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
  nextId: number;
}

const ASCII_ENC = new TextEncoder();
const DEFAULT_MEDIA_BOX: PdfBoxTuple = [0, 0, 612, 792];

function normalizeRotation(raw: number): PdfPageRotation {
  const mod = ((Math.round(raw) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

function extractResourcesDescriptor(dict: string): InheritedResources | null {
  const ind = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(dict);
  if (ind?.[1]) {
    return { indirectObjNum: Number.parseInt(ind[1], 10), inlineDict: null };
  }
  const key = /\/Resources\s*/.exec(dict);
  if (!key) return null;
  const span = extractBalancedDictSpan(dict, key.index + key[0].length);
  return span ? { indirectObjNum: null, inlineDict: span.text } : null;
}

/** Resolves direct `/Key [a 0 R b 0 R]` or indirect `/Key N 0 R` ignoring PDF `%` comments (#911, #912). */
export function resolveIndirectArrayRefs(
  dict: string,
  key: string,
  objMap: ReadonlyMap<number, string>,
): string[] | null {
  const inner = resolveArrayInner(dict, key, objMap);
  return inner === null ? null : pdfReferenceStrings(inner);
}

function parseTrailerHeader(pdfBytes: Uint8Array, operation: string) {
  const tail = decodeTrailerTail(pdfBytes);
  let prevXref = -1;
  for (const m of tail.matchAll(/startxref\s+(\d+)/g)) {
    prevXref = Number.parseInt(m[1] ?? "-1", 10);
  }
  if (prevXref < 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF does not have a classic trailer/startxref.`,
    );
  }
  const meta: TrailerMeta = {};
  const tIdx = tail.lastIndexOf("trailer");
  if (tIdx >= 0) mergeTrailerMeta(meta, tail.slice(tIdx));

  // Follow classic trailer dicts across linearized PDFs where /Root lives in the head trailer (#932).
  if (!meta.rootRef || !meta.size || !meta.infoRef || !meta.idFirstHex) {
    scanTrailerDictsIntoMeta(pdfBytes, meta);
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
    ...(meta.infoRef ? { infoRef: meta.infoRef } : {}),
    ...(meta.idFirstHex ? { idFirstHex: meta.idFirstHex } : {}),
  };
}

function buildObjMap(pdfBytes: Uint8Array, initialMaxId: number) {
  const objMap = new Map<number, string>();
  let maxId = initialMaxId;
  for (const obj of parseIndirectObjects(pdfBytes)) {
    maxId = Math.max(maxId, obj.objectNumber);
    const sp = splitObjectStream(obj.bodyBytes);
    objMap.set(
      obj.objectNumber,
      decodeLatin1Fast(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes).trim(),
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
  const seen = new Set<number>();

  const walk = (objNum: number, inherited: InheritedTreeState) => {
    if (seen.has(objNum)) return;
    seen.add(objNum);
    const dict = objMap.get(objNum);
    if (!dict) return;
    const mediaBox = parseBoxEntry(dict, "MediaBox", objMap) ?? inherited.mediaBox;
    const rawCropBox = parseBoxEntry(dict, "CropBox", objMap) ?? inherited.rawCropBox;
    const cropBox = rawCropBox ? intersectBoxes(mediaBox, rawCropBox) : mediaBox;
    const rotate = parseRotateEntry(dict) ?? inherited.rotate;
    const resources = extractResourcesDescriptor(dict) ?? inherited.inheritedResources;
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
    for (const ref of resolveIndirectArrayRefs(dict, "Kids", objMap) ?? []) {
      const id = Number.parseInt(ref, 10);
      if (Number.isFinite(id)) walk(id, nextInherited);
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
  const trailer = parseTrailerHeader(pdfBytes, operation);
  const { objMap, maxId } = buildObjMap(pdfBytes, trailer.size - 1);
  const rootDict = objMap.get(trailer.rootNum);
  if (!rootDict) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: catalog object ${trailer.rootNum} is not directly accessible.`,
    );
  }
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R\b/.exec(stripPdfComments(rootDict))?.[1];
  const pages = pagesRef ? walkPageTree(objMap, Number.parseInt(pagesRef, 10)) : [];
  if (pages.length === 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: unable to resolve page tree entries.`,
    );
  }
  return { ...trailer, objMap, pages, nextId: maxId + 1 };
}

/** Wraps existing page `/Contents` (direct array, indirect array, or single ref) in `q ... Q` before overlay. */
export function wrapPageContentsWithOverlay(
  pageDict: string,
  objMap: ReadonlyMap<number, string>,
  overlayStreamId: number,
  qStreamId: number,
  bigQStreamId: number,
): string {
  const existing = resolveIndirectArrayRefs(pageDict, "Contents", objMap) ?? [];
  const stripped = stripBalancedPdfDictEntry(pageDict, "/Contents").text;
  const refs =
    existing.length > 0
      ? [`${qStreamId} 0 R`, ...existing, `${bigQStreamId} 0 R`, `${overlayStreamId} 0 R`]
      : [`${overlayStreamId} 0 R`];
  return stripped.replace(/>>\s*$/, ` /Contents [${refs.join(" ")}] >>`);
}

/** Appends annotation object IDs to `/Annots`, preserving inline dicts and indirect refs (#912, #926). */
export function appendPageAnnots(
  pageDict: string,
  objMap: ReadonlyMap<number, string>,
  newAnnotIds: readonly number[],
): string {
  const rawInner = resolveArrayInner(pageDict, "Annots", objMap);
  const existingClean = rawInner !== null ? stripPdfComments(rawInner).trim() : "";
  const addedRefs = newAnnotIds.map((id) => `${id} 0 R`).join(" ");
  const merged = existingClean ? `${existingClean} ${addedRefs}` : addedRefs;
  const stripped = stripBalancedPdfDictEntry(pageDict, "/Annots").text;
  return stripped.replace(/>>\s*$/, ` /Annots [${merged}] >>`);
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
  newObjects: readonly { id: number; bytes: Uint8Array }[],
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

  const entries: { id: number; off: number }[] = [];
  for (const obj of newObjects) {
    entries.push({ id: obj.id, off: offset });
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
      xref += `${String(entries[k]?.off ?? 0).padStart(10, "0")} 00000 n \n`;
    }
    i = j;
  }
  const infoEntry = ctx.infoRef ? ` /Info ${ctx.infoRef}` : "";
  const idEntry = ctx.idFirstHex ? ` /ID [<${ctx.idFirstHex}> <${generateFreshPdfIdHex()}>]` : "";
  xref += `trailer\n<< /Size ${nextSize} /Root ${ctx.rootRef} /Prev ${ctx.prevXref}${infoEntry}${idEntry} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  push(ASCII_ENC.encode(xref));

  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  const verifyCtx = loadEditablePdfContext(out, `verify ${operation}`);
  if (verifyCtx.pages.length !== ctx.pages.length) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Incremental ${operation} altered page count (${ctx.pages.length} -> ${verifyCtx.pages.length}).`,
    );
  }
  return out;
}
