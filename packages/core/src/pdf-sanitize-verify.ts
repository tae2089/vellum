import { VellumError } from "./errors.js";
import { buildClassicTrailer, readClassicSource, xrefReference } from "./pdf-classic-xref.js";
import { rewritePdfEntries, updateStreamLength } from "./pdf-name-entries.js";
import {
  type ParsedIndirectObject,
  parseIndirectObjects,
  splitObjectStream,
} from "./pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "./pdf-raw-latin1.js";
import { pdfReferenceNumbers } from "./pdf-reference-scan.js";
import { resolveRewriteLengths } from "./pdf-rewrite-length.js";
import { removalCategory } from "./pdf-sanitize-dict.js";

export type SanitizeCategoryLike =
  "metadata" | "javascript" | "attachments" | "annotations" | "actions" | "forms";

export interface SanitizedObjectEntry {
  objectNumber: number;
  generationNumber: number;
  dict: string;
  streamData: Uint8Array | null;
}

/** Validate the trailer. sanitizeObjectDict rejects compressed object and
 * xref streams by their dictionary type, not by text in the page content. */
export function assertClassicXrefPdf(pdfBytes: Uint8Array, operation: string) {
  const { objects, fields, prevXref } = readClassicSource(pdfBytes);
  const root = /^(\d+)\s+\d+\s+R$/.exec(fields.get("Root") ?? "");
  if (!root || prevXref < 0)
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Cannot ${operation}: PDF trailer is missing /Root or startxref.`,
    );
  if (fields.has("Encrypt"))
    throw new VellumError("PAGE_OPERATION_FAILED", "Cannot sanitize an encrypted PDF.");
  const info = /^(\d+)\s+\d+\s+R$/.exec(fields.get("Info") ?? "");
  return {
    objects: resolveRewriteLengths(objects),
    rootObjNum: Number(root[1]),
    infoObjNum: info ? Number(info[1]) : 0,
  };
}

/** Keeps only indirect objects reachable from `roots` (physically dropping orphaned payloads) (#861). */
export function filterReachableSanitizedObjects(
  entries: readonly SanitizedObjectEntry[],
  roots: readonly number[],
): SanitizedObjectEntry[] {
  const byId = new Map<number, SanitizedObjectEntry>();
  for (const e of entries) byId.set(e.objectNumber, e);
  const visited = new Set<number>();
  const stack = [...roots];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined || visited.has(cur)) continue;
    const entry = byId.get(cur);
    if (!entry) continue;
    visited.add(cur);
    for (const ref of pdfReferenceNumbers(entry.dict)) {
      if (!visited.has(ref) && byId.has(ref)) stack.push(ref);
    }
  }
  return entries.filter((e) => visited.has(e.objectNumber));
}

function findResidual(obj: ParsedIndirectObject, categories: ReadonlySet<SanitizeCategoryLike>) {
  const sp = splitObjectStream(obj.bodyBytes);
  const dict = decodeRawLatin1(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
  let found: SanitizeCategoryLike | undefined;
  rewritePdfEntries(dict, ({ key, valueName }) => {
    const category = removalCategory(key, valueName);
    if (category && categories.has(category)) found = category;
    return undefined;
  });
  return found;
}

/** Appends a single indirect object dict (and optional stream with exact `/Length`) to `chunks`. */
export function appendSanitizedObjectChunk(
  chunks: Uint8Array[],
  objNum: number,
  genNum: number,
  dict: string,
  streamData: Uint8Array | null,
): number {
  const finalDict = streamData !== null ? updateStreamLength(dict, streamData.byteLength) : dict;
  const head = encodeRawLatin1(`${objNum} ${genNum} obj\n${finalDict}`);
  chunks.push(head);
  if (streamData === null) {
    const tail = encodeRawLatin1("\nendobj\n");
    chunks.push(tail);
    return head.byteLength + tail.byteLength;
  }
  const sHead = encodeRawLatin1("\nstream\n");
  const sTail = encodeRawLatin1("\nendstream\nendobj\n");
  chunks.push(sHead, streamData, sTail);
  return head.byteLength + sHead.byteLength + streamData.byteLength + sTail.byteLength;
}

/** Builds a clean single-xref table and trailer block preserving actual object generation numbers (#955). */
export function buildSanitizedXrefTrailer(
  size: number,
  rootObjNum: number,
  infoObjNum: number,
  offsets: ReadonlyMap<number, number>,
  xrefOff: number,
  generations?: ReadonlyMap<number, number>,
): Uint8Array {
  return buildClassicTrailer(offsets, generations, xrefOff, {
    size,
    rootRef: xrefReference(rootObjNum, generations),
    infoRef: infoObjNum > 0 ? xrefReference(infoObjNum, generations) : undefined,
  });
}

/** Returns true when any indirect object dict contains `/AcroForm` or `/XFA` (#964). */
export function hasResidualFormEntries(pdfBytes: Uint8Array): boolean {
  const forms = new Set<SanitizeCategoryLike>(["forms"]);
  for (const obj of parseIndirectObjects(pdfBytes)) {
    if (findResidual(obj, forms)) return true;
  }
  return false;
}

/** Verifies the rebuilt sanitized PDF contains no residual keys for removed categories (#861, #964). */
export function verifySanitizedOutput(
  outputBytes: Uint8Array,
  removedCategories: readonly SanitizeCategoryLike[],
  rootObjNum: number,
): void {
  const { objects, fields } = readClassicSource(outputBytes);
  if (!objects.some((o) => o.objectNumber === rootObjNum)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Sanitize verification failed: catalog object ${rootObjNum} missing in output.`,
    );
  }
  const requested = new Set(removedCategories);
  if (requested.has("metadata") && fields.has("Info")) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Sanitize verification failed: trailer /Info still present.",
    );
  }
  for (const obj of objects) {
    const hit = findResidual(obj, requested);
    if (hit)
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Sanitize verification failed: residual ${hit} entry found in object ${obj.objectNumber}.`,
      );
  }
}
