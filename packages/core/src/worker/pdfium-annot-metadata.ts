import { isSafeAnnotationImageDataUrl } from "../annotation-image.js";
import type { Annotation, AnnotationStatus } from "../annotation-types.js";
import { scanPdfDictEntries } from "../pdf-dict-strip.js";
import { findDictionaryEnd } from "../pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../pdf-raw-latin1.js";
import {
  appendIncrementalUpdate,
  type IncrementalObjUpdate,
  indexObjectsByNm,
  type ParsedPdfObj,
  parseTrailerFields,
  rewriteWithPatchedObjects,
} from "./pdfium-annot-object-update.js";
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

function buildReplyUpdate(
  childObj: ParsedPdfObj,
  parentObj: ParsedPdfObj,
): IncrementalObjUpdate | null {
  const dictEnd = findDictionaryEnd(encodeRawLatin1(childObj.body), 0);
  const closeIdx = dictEnd >= 2 ? dictEnd - 2 : -1;
  if (closeIdx < 0) return null;
  const patchedBody =
    `${childObj.body.slice(0, closeIdx)}/IRT ${parentObj.objNum} ${parentObj.gen} R /RT /R ` +
    childObj.body.slice(closeIdx);
  return {
    objNum: childObj.objNum,
    gen: childObj.gen,
    patchedBody,
    content: `${childObj.objNum} ${childObj.gen} obj\n${patchedBody}\nendobj\n`,
  };
}

function collectReplyUpdates(
  pdfBytes: Uint8Array,
  replies: Annotation[],
  exportableIds: ReadonlySet<string>,
): {
  updates: IncrementalObjUpdate[];
  alreadyLinkedCount: number;
  unlinkedReplyIds: string[];
} {
  const nmToObj = indexObjectsByNm(pdfBytes);
  const updates: IncrementalObjUpdate[] = [];
  const unlinkedReplyIds: string[] = [];
  let alreadyLinkedCount = 0;
  for (const reply of replies) {
    const parentId = reply.inReplyTo;
    if (!parentId) continue;
    const childObj = nmToObj.get(reply.id);
    if (
      childObj &&
      scanPdfDictEntries(childObj.body).some(
        (e) =>
          e.decodedKey === "/IRT" &&
          /^\d+\s+\d+\s+R\b/.test(childObj.body.slice(e.valueStart, e.valueEnd).trim()),
      )
    ) {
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
  const trailer = parseTrailerFields(pdfBytes, pdfText);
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
    pdfBytes,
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
