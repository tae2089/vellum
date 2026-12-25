import { VellumError } from "./errors.js";
import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import {
  hasCompressedObjectOrXrefStream,
  hasPdfByteToken,
  hasTrailerEncryptBytes,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export type PdfBoxTuple = readonly [number, number, number, number];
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

function parseBoxEntry(dict: string, key: string): PdfBoxTuple | null {
  const re = new RegExp(
    `\\/${key}\\s*\\[\\s*([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s+([-\\d.]+)\\s*\\]`,
  );
  const m = re.exec(dict);
  if (!m) return null;
  const vals = [
    Number.parseFloat(m[1] ?? "0"),
    Number.parseFloat(m[2] ?? "0"),
    Number.parseFloat(m[3] ?? "0"),
    Number.parseFloat(m[4] ?? "0"),
  ];
  if (vals.some((v) => !Number.isFinite(v))) return null;
  return [
    Math.min(vals[0] ?? 0, vals[2] ?? 0),
    Math.min(vals[1] ?? 0, vals[3] ?? 0),
    Math.max(vals[0] ?? 0, vals[2] ?? 0),
    Math.max(vals[1] ?? 0, vals[3] ?? 0),
  ];
}

function intersectBoxes(a: PdfBoxTuple, b: PdfBoxTuple): PdfBoxTuple {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[2], b[2]);
  const y1 = Math.min(a[3], b[3]);
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : a;
}

function extractBalancedDictAt(text: string, openIdx: number): string | null {
  if (text[openIdx] !== "<" || text[openIdx + 1] !== "<") return null;
  let depth = 1;
  let i = openIdx + 2;
  while (i < text.length && depth > 0) {
    if (text[i] === "<" && text[i + 1] === "<") {
      depth += 1;
      i += 2;
      continue;
    }
    if (text[i] === ">" && text[i + 1] === ">") {
      depth -= 1;
      i += 2;
      continue;
    }
    i += 1;
  }
  return depth === 0 ? text.slice(openIdx, i) : null;
}

function extractResourcesDescriptor(dict: string): InheritedResources | null {
  const ind = /\/Resources\s+(\d+)\s+\d+\s+R\b/.exec(dict);
  if (ind?.[1]) {
    return { indirectObjNum: Number.parseInt(ind[1], 10), inlineDict: null };
  }
  const key = /\/Resources\s*/.exec(dict);
  if (!key) return null;
  const inline = extractBalancedDictAt(dict, key.index + key[0].length);
  return inline ? { indirectObjNum: null, inlineDict: inline } : null;
}

function parseRefList(text: string): string[] {
  const refs: string[] = [];
  for (const m of text.matchAll(/(\d+\s+\d+\s+R)\b/g)) {
    if (m[1]) refs.push(m[1]);
  }
  return refs;
}

/** Resolves direct `/Key [a 0 R b 0 R]` or indirect `/Key N 0 R` array references. */
export function resolveIndirectArrayRefs(
  dict: string,
  key: string,
  objMap: ReadonlyMap<number, string>,
): string[] | null {
  const direct = new RegExp(`\\/${key}\\s*\\[([^\\]]*)\\]`).exec(dict);
  if (direct?.[1] !== undefined) return parseRefList(direct[1]);

  const indirect = new RegExp(`\\/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(dict);
  if (!indirect?.[1]) return null;
  const targetNum = Number.parseInt(indirect[1], 10);
  const targetBody = objMap.get(targetNum);
  if (!targetBody) return null;
  const trimmed = targetBody.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return parseRefList(trimmed.slice(1, -1));
  }
  return [`${targetNum} 0 R`];
}

function parseTrailerHeader(pdfBytes: Uint8Array, operation: string) {
  const tail = decodeTrailerTail(pdfBytes);
  let prevXref = -1;
  const re = /startxref\s+(\d+)/g;
  let m = re.exec(tail);
  while (m) {
    prevXref = Number.parseInt(m[1] ?? "-1", 10);
    m = re.exec(tail);
  }
  const tIdx = tail.lastIndexOf("trailer");
  if (tIdx < 0 || prevXref < 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF does not have a classic trailer/startxref.`,
    );
  }
  const slice = tail.slice(tIdx);
  const sizeStr = /\/Size\s+(\d+)/.exec(slice)?.[1];
  const rootRef = /\/Root\s+(\d+\s+\d+\s+R)/.exec(slice)?.[1];
  if (!sizeStr || !rootRef) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF trailer is missing /Size or /Root.`,
    );
  }
  return {
    size: Number.parseInt(sizeStr, 10),
    rootRef,
    rootNum: Number.parseInt(rootRef, 10),
    prevXref,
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
  const m = /\/Rotate\s+(-?\d+)/.exec(dict);
  if (!m?.[1]) return null;
  return normalizeRotation(Number.parseInt(m[1], 10));
}

function inheritNodeState(dict: string, inherited: Omit<EditablePageEntry, "objNum">) {
  const mediaBox = parseBoxEntry(dict, "MediaBox") ?? inherited.mediaBox;
  const rawCrop = parseBoxEntry(dict, "CropBox");
  const cropBox = rawCrop ? intersectBoxes(mediaBox, rawCrop) : mediaBox;
  const rotate = parseRotateEntry(dict) ?? inherited.rotate;
  const resources = extractResourcesDescriptor(dict) ?? inherited.inheritedResources;
  return { mediaBox, cropBox, rotate, inheritedResources: resources };
}

function walkPageTree(
  objMap: ReadonlyMap<number, string>,
  pagesRootNum: number,
): EditablePageEntry[] {
  const pages: EditablePageEntry[] = [];
  const seen = new Set<number>();

  const walk = (objNum: number, inherited: Omit<EditablePageEntry, "objNum">) => {
    if (seen.has(objNum)) return;
    seen.add(objNum);
    const dict = objMap.get(objNum);
    if (!dict) return;
    const state = inheritNodeState(dict, inherited);
    if (/\/Type\s*\/Page(?!s)\b/.test(dict)) {
      pages.push({
        objNum,
        mediaBox: state.mediaBox,
        cropBox: state.cropBox,
        rotate: state.rotate,
        inheritedResources: inherited.inheritedResources,
      });
      return;
    }
    const kids = resolveIndirectArrayRefs(dict, "Kids", objMap) ?? [];
    for (const ref of kids) {
      const id = Number.parseInt(ref, 10);
      if (Number.isFinite(id)) walk(id, state);
    }
  };

  walk(pagesRootNum, {
    mediaBox: DEFAULT_MEDIA_BOX,
    cropBox: DEFAULT_MEDIA_BOX,
    rotate: 0,
    inheritedResources: { indirectObjNum: null, inlineDict: null },
  });
  return pages;
}

/** Throws `PAGE_OPERATION_FAILED` if `pdfBytes` is encrypted so editors never strip `/Encrypt` or corrupt ciphertext (#815). */
export function assertUnencryptedPdf(pdfBytes: Uint8Array, operation: string): void {
  if (hasTrailerEncryptBytes(pdfBytes) || hasPdfByteToken(pdfBytes, "/Encrypt <<")) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF is password-protected/encrypted. Decrypt it before editing.`,
    );
  }
}

/**
 * Loads a classic xref PDF for incremental editing, failing closed on encrypted PDFs or
 * compressed `/ObjStm` / `/XRef` streams and resolving indirect `/Kids` + inherited attributes (#797, #815).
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
  const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R\b/.exec(rootDict)?.[1];
  const pages = pagesRef ? walkPageTree(objMap, Number.parseInt(pagesRef, 10)) : [];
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
  };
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

/** Appends annotation object IDs to `/Annots`, preserving direct or indirect arrays without duplicate keys. */
export function appendPageAnnots(
  pageDict: string,
  objMap: ReadonlyMap<number, string>,
  newAnnotIds: readonly number[],
): string {
  const existing = resolveIndirectArrayRefs(pageDict, "Annots", objMap) ?? [];
  const allRefs = [...existing, ...newAnnotIds.map((id) => `${id} 0 R`)];
  const stripped = stripBalancedPdfDictEntry(pageDict, "/Annots").text;
  return stripped.replace(/>>\s*$/, ` /Annots [${allRefs.join(" ")}] >>`);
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
 * Appends a valid incremental PDF update and verifies the output page count matches
 * the input document before returning (#797).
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
  xref += `trailer\n<< /Size ${nextSize} /Root ${ctx.rootRef} /Prev ${ctx.prevXref} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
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
