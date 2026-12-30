import type { Annotation } from "../annotation-types.js";
import { isPdfEncryptedOrUnknown } from "../pdf-object-parser.js";
import type {
  AnnotationImageFallbackEntry,
  PageInfo,
  SaveDocumentBufferResult,
  SaveDocumentOptions,
} from "../types.js";
import type { DecodedRasterImage } from "./pdfium-annot-appearance.js";
import {
  createAnnotationPageObjects,
  type ExtendedAnnotPdfiumModule,
} from "./pdfium-annot-objects.js";
import { inkError } from "./pdfium-ink.js";
import { writePdfNoteAppearance } from "./pdfium-note-appearance.js";
import {
  assertNoAbortedSignatureFallbacks,
  buildImageFallbackWarning,
  canDecodeRasterImages,
  countDuplicateImageAnnotations,
  deduplicateSavedPdfImages,
  getPreparedAnnotationImagesMeta,
  notifyImageFallbackWarning,
  setLastSaveImageFallbackWarning,
} from "./stamp-image-budget.js";

export interface ImageEmbedAttempt {
  attempted: boolean;
  embedded: boolean;
}

export interface ImageFallbackContext {
  entries: AnnotationImageFallbackEntry[];
  preDecode: ReadonlyMap<string, AnnotationImageFallbackEntry>;
}

/**
 * Wraps PDFium image object calls for a single annotation export so we can detect
 * when a decoded signature/stamp bitmap failed to embed and fell back to border+text (#1385).
 */
export function observeImageEmbed(
  pdfium: ExtendedAnnotPdfiumModule,
  track: boolean,
): { module: ExtendedAnnotPdfiumModule; attempt: ImageEmbedAttempt } {
  const attempt: ImageEmbedAttempt = { attempted: false, embedded: false };
  if (!track) return { module: pdfium, attempt };
  const origSetBitmap = pdfium._FPDFImageObj_SetBitmap;
  if (typeof origSetBitmap !== "function") {
    return { module: pdfium, attempt: { attempted: true, embedded: false } };
  }
  const wrapped: ExtendedAnnotPdfiumModule = Object.create(pdfium);
  wrapped._FPDFImageObj_SetBitmap = (
    pages: number,
    count: number,
    imageObj: number,
    bitmap: number,
  ) => {
    attempt.attempted = true;
    const ok = origSetBitmap.call(pdfium, pages, count, imageObj, bitmap);
    if (ok) attempt.embedded = true;
    return ok;
  };
  return { module: wrapped, attempt };
}

export function getAnnotationImageRef(
  annotation: Annotation,
): { type: "signature" | "stamp"; url: string } | null {
  if (annotation.inReplyTo) return null;
  const { kind } = annotation;
  if (kind.type !== "signature" && kind.type !== "stamp") return null;
  const url = kind.imageDataUrl ?? null;
  if (!url) return null;
  return { type: kind.type, url };
}

/** Creates annotation PDFium objects while recording any image fallback onto `fallbackOut`. */
export function createTrackedAnnotationObjects(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  decodedImages: ReadonlyMap<string, DecodedRasterImage> | undefined,
  target: "page" | "annotation",
  fallbackOut?: ImageFallbackContext,
): number[] {
  const imageRef = fallbackOut ? getAnnotationImageRef(annotation) : null;
  const { module, attempt } = observeImageEmbed(pdfium, Boolean(imageRef));
  const objects = createAnnotationPageObjects(
    module,
    docHandle,
    page,
    pageInfo,
    annotation,
    decodedImages,
    target,
  );
  if (imageRef && fallbackOut) {
    recordAnnotationImageFallback(
      annotation,
      decodedImages,
      attempt,
      fallbackOut.entries,
      fallbackOut.preDecode,
    );
  }
  return objects;
}

export function appendTrackedAppearance(
  pdfium: ExtendedAnnotPdfiumModule,
  docHandle: number,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  decodedImages?: ReadonlyMap<string, DecodedRasterImage>,
  fallbackOut?: ImageFallbackContext,
): void {
  if (annotation.kind.type === "note") {
    writePdfNoteAppearance(pdfium, page, annot, pageInfo, annotation);
    return;
  }
  const imageRef = fallbackOut ? getAnnotationImageRef(annotation) : null;
  if (typeof pdfium._FPDFAnnot_AppendObject !== "function") {
    if (imageRef && fallbackOut) {
      recordAnnotationImageFallback(
        annotation,
        decodedImages,
        { attempted: false, embedded: false },
        fallbackOut.entries,
        fallbackOut.preDecode,
      );
    }
    return;
  }
  const objects = createTrackedAnnotationObjects(
    pdfium,
    docHandle,
    page,
    pageInfo,
    annotation,
    decodedImages,
    "annotation",
    fallbackOut,
  );
  for (const [index, obj] of objects.entries()) {
    if (!pdfium._FPDFAnnot_AppendObject(annot, obj) && annotation.kind.type === "ink") {
      // Only objects successfully appended so far are owned by the PDF.
      for (let i = index; i < objects.length; i++) pdfium._FPDFPageObj_Destroy(objects[i]);
      throw inkError();
    }
  }
}

export function recordAnnotationImageFallback(
  annotation: Annotation,
  decodedImages: ReadonlyMap<string, DecodedRasterImage> | undefined,
  attempt: ImageEmbedAttempt,
  fallbackEntries: AnnotationImageFallbackEntry[],
  preDecodeReasons: ReadonlyMap<string, AnnotationImageFallbackEntry>,
): void {
  const ref = getAnnotationImageRef(annotation);
  if (!ref) return;
  const hasDecoded = Boolean(decodedImages?.has(ref.url));
  if (hasDecoded && attempt.embedded) return;
  const existing = preDecodeReasons.get(annotation.id);
  if (!hasDecoded && existing) {
    fallbackEntries.push(existing);
    return;
  }
  const reason = hasDecoded
    ? "embed_failed"
    : canDecodeRasterImages()
      ? "decode_failed"
      : "unsupported_environment";
  fallbackEntries.push({
    annotationId: annotation.id,
    annotationType: ref.type,
    pageIndex: annotation.pageIndex,
    pageNumber: annotation.pageIndex + 1,
    reason,
  });
}

export function indexPreDecodeFallbacks(
  decodedImages: ReadonlyMap<string, DecodedRasterImage> | undefined,
): Map<string, AnnotationImageFallbackEntry> {
  const map = new Map<string, AnnotationImageFallbackEntry>();
  const meta = getPreparedAnnotationImagesMeta(decodedImages);
  if (!meta) return map;
  for (const entry of meta.fallbackEntries) {
    map.set(entry.annotationId, entry);
  }
  return map;
}

export function finalizeExportWithImageReport(
  rawSaved: ArrayBuffer,
  annotations: readonly Annotation[],
  options: SaveDocumentOptions,
  decodedImages: ReadonlyMap<string, DecodedRasterImage> | undefined,
  fallbackEntries: readonly AnnotationImageFallbackEntry[],
): SaveDocumentBufferResult {
  const warning = buildImageFallbackWarning(fallbackEntries);
  assertNoAbortedSignatureFallbacks(warning, options);
  const preMeta = getPreparedAnnotationImagesMeta(decodedImages);
  const dupHints = Math.max(
    preMeta?.deduplicatedCount ?? 0,
    options.includeAnnotations ? countDuplicateImageAnnotations(annotations) : 0,
  );
  const savedBytes = new Uint8Array(rawSaved);
  const dedup = deduplicateSavedPdfImages(
    savedBytes,
    dupHints,
    isPdfEncryptedOrUnknown(savedBytes),
  );
  const pdfBytes =
    dedup.bytes === savedBytes
      ? rawSaved
      : (dedup.bytes.buffer.slice(
          dedup.bytes.byteOffset,
          dedup.bytes.byteOffset + dedup.bytes.byteLength,
        ) as ArrayBuffer);
  setLastSaveImageFallbackWarning(warning);
  if (warning) notifyImageFallbackWarning(warning);
  return {
    pdfBytes,
    imageFallbackWarning: warning,
    deduplicatedImageCount: Math.max(dupHints, dedup.deduplicatedStreamCount),
  };
}
