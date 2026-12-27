import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { bytesToHex } from "../pdf-crypto.js";
import { MAX_IMAGE_PIXELS } from "../pdf-flate-inflate.js";
import { sha256Bytes } from "../pdf-sha.js";
import type { AnnotationImageFallbackEntry, AnnotationImageFallbackReason } from "../save-types.js";
import type { DecodedRasterImage } from "./pdfium-annot-appearance.js";
import { decodeImageDataUrlPayload, parseRasterImageHeader } from "./stamp-image-header.js";

export {
  assertNoAbortedSignatureFallbacks,
  buildImageFallbackWarning,
  deduplicateSavedPdfImages,
  getLastSaveImageFallbackWarning,
  notifyImageFallbackWarning,
  setLastSaveImageFallbackWarning,
} from "./stamp-image-warning.js";

/** Hard per-image decoded pixel ceiling for signature/stamp annotations (4096 × 4096). */
export const MAX_STAMP_IMAGE_PIXELS = MAX_IMAGE_PIXELS;
/** Hard cumulative decoded pixel ceiling across a single save (32M pixels). */
export const MAX_TOTAL_STAMP_IMAGE_PIXELS = 32 * 1024 * 1024;
/** Maximum rendered width/height when rasterizing annotation images into PDFium bitmaps. */
export const MAX_STAMP_EMBEDDED_DIM = 2048;

export interface StampImageBudgetOptions {
  maxImagePixels?: number;
  maxTotalImagePixels?: number;
  abortOnSignatureImageFailure?: boolean;
}

export interface PreparedAnnotationImagesResult {
  images: Map<string, DecodedRasterImage>;
  fallbackEntries: AnnotationImageFallbackEntry[];
  /** Number of duplicate annotation image references collapsed to a single decoded entry. */
  deduplicatedCount: number;
  totalSourcePixels: number;
  totalDecodedPixels: number;
}

export interface ImageAnnotationRef {
  annotation: Annotation;
  type: "signature" | "stamp";
  url: string;
}

interface PrepareContext {
  maxImagePixels: number;
  maxTotalImagePixels: number;
  decodeSupported: boolean;
  images: Map<string, DecodedRasterImage>;
  fallbackEntries: AnnotationImageFallbackEntry[];
  urlToHash: Map<string, string>;
  hashToResult: Map<string, DecodedRasterImage | AnnotationImageFallbackReason>;
  deduplicatedCount: number;
  reservedSourcePixels: number;
  totalSourcePixels: number;
  totalDecodedPixels: number;
}

const preparedImagesMeta = new WeakMap<
  ReadonlyMap<string, DecodedRasterImage>,
  PreparedAnnotationImagesResult
>();

export function getPreparedAnnotationImagesMeta(
  images: ReadonlyMap<string, DecodedRasterImage> | undefined,
): PreparedAnnotationImagesResult | undefined {
  return images ? preparedImagesMeta.get(images) : undefined;
}

export function canDecodeRasterImages(): boolean {
  return typeof createImageBitmap === "function" && typeof OffscreenCanvas !== "undefined";
}

function resolveCap(requested: number | undefined, hardMax: number): number {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    return hardMax;
  }
  return Math.min(hardMax, Math.max(1, Math.floor(requested)));
}

export function collectImageAnnotations(annotations: readonly Annotation[]): ImageAnnotationRef[] {
  const refs: ImageAnnotationRef[] = [];
  for (const annotation of annotations) {
    if (annotation.inReplyTo) continue;
    const { kind } = annotation;
    if (kind.type !== "signature" && kind.type !== "stamp") continue;
    const url = kind.imageDataUrl ?? null;
    if (!url) continue;
    refs.push({ annotation, type: kind.type, url });
  }
  return refs;
}

export function countDuplicateImageAnnotations(annotations: readonly Annotation[]): number {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const ref of collectImageAnnotations(annotations)) {
    if (seen.has(ref.url)) {
      duplicates++;
      continue;
    }
    const payload = decodeImageDataUrlPayload(ref.url);
    const key = payload ? `sha256:${bytesToHex(sha256Bytes(payload.bytes))}` : ref.url;
    if (seen.has(key)) duplicates++;
    else {
      seen.add(ref.url);
      seen.add(key);
    }
  }
  return duplicates;
}

export function makeFallbackEntry(
  ref: ImageAnnotationRef,
  reason: AnnotationImageFallbackReason,
): AnnotationImageFallbackEntry {
  return {
    annotationId: ref.annotation.id,
    annotationType: ref.type,
    pageIndex: ref.annotation.pageIndex,
    pageNumber: ref.annotation.pageIndex + 1,
    reason,
  };
}

function assertHeaderWithinBudget(
  width: number,
  height: number,
  pixels: number,
  ctx: PrepareContext,
  pageNumber: number,
): void {
  if (pixels > ctx.maxImagePixels) {
    throw new VellumError(
      "PDF_DATA_LIMIT_EXCEEDED",
      `Annotation image on page ${pageNumber} (${width}x${height}, ${pixels} px) exceeds per-image pixel limit (${ctx.maxImagePixels} px).`,
      { details: { width, height, pixels, maxImagePixels: ctx.maxImagePixels, pageNumber } },
    );
  }
  const nextTotal = ctx.reservedSourcePixels + pixels;
  if (nextTotal > ctx.maxTotalImagePixels) {
    throw new VellumError(
      "PDF_DATA_LIMIT_EXCEEDED",
      `Total annotation image pixels (${nextTotal} px) exceed save pixel budget (${ctx.maxTotalImagePixels} px) at page ${pageNumber}.`,
      {
        details: {
          totalPixels: nextTotal,
          maxTotalImagePixels: ctx.maxTotalImagePixels,
          pageNumber,
        },
      },
    );
  }
}

async function decodeOneRasterImage(
  bytes: Uint8Array,
  mimeType: string,
  declaredWidth: number,
  declaredHeight: number,
): Promise<DecodedRasterImage | null> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const bitmap = await createImageBitmap(blob);
  let canvas: OffscreenCanvas | null = null;
  try {
    const scale = Math.min(
      1,
      MAX_STAMP_EMBEDDED_DIM /
        Math.max(bitmap.width || declaredWidth, bitmap.height || declaredHeight),
    );
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    canvas = new OffscreenCanvas(width, height);
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return null;
    ctx2d.drawImage(bitmap, 0, 0, width, height);
    const imageData = ctx2d.getImageData(0, 0, width, height);
    const rgba = new Uint8ClampedArray(imageData.data.length);
    rgba.set(imageData.data);
    ctx2d.clearRect(0, 0, width, height);
    return { width, height, rgba };
  } finally {
    bitmap.close();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  }
}

function applyCachedHash(ctx: PrepareContext, ref: ImageAnnotationRef, hash: string): boolean {
  if (!ctx.hashToResult.has(hash)) return false;
  ctx.deduplicatedCount++;
  const prev = ctx.hashToResult.get(hash);
  if (typeof prev === "string") ctx.fallbackEntries.push(makeFallbackEntry(ref, prev));
  else if (prev) ctx.images.set(ref.url, prev);
  return true;
}

async function processSingleImageRef(ctx: PrepareContext, ref: ImageAnnotationRef): Promise<void> {
  const cachedHash = ctx.urlToHash.get(ref.url);
  if (cachedHash && applyCachedHash(ctx, ref, cachedHash)) return;

  const payload = decodeImageDataUrlPayload(ref.url);
  if (!payload) {
    const key = `invalid:${ref.url}`;
    ctx.urlToHash.set(ref.url, key);
    ctx.hashToResult.set(key, "invalid_url");
    ctx.fallbackEntries.push(makeFallbackEntry(ref, "invalid_url"));
    return;
  }

  const digest = bytesToHex(sha256Bytes(payload.bytes));
  ctx.urlToHash.set(ref.url, digest);
  if (applyCachedHash(ctx, ref, digest)) return;

  const header = parseRasterImageHeader(payload.bytes, payload.mimeType);
  if (!header) {
    ctx.hashToResult.set(digest, "header_invalid");
    ctx.fallbackEntries.push(makeFallbackEntry(ref, "header_invalid"));
    return;
  }

  assertHeaderWithinBudget(
    header.width,
    header.height,
    header.pixels,
    ctx,
    ref.annotation.pageIndex + 1,
  );
  ctx.reservedSourcePixels += header.pixels;

  if (!ctx.decodeSupported) {
    ctx.hashToResult.set(digest, "unsupported_environment");
    ctx.fallbackEntries.push(makeFallbackEntry(ref, "unsupported_environment"));
    return;
  }

  let decoded: DecodedRasterImage | null = null;
  try {
    decoded = await decodeOneRasterImage(
      payload.bytes,
      payload.mimeType,
      header.width,
      header.height,
    );
  } catch {
    decoded = null;
  }

  if (!decoded) {
    ctx.hashToResult.set(digest, "decode_failed");
    ctx.fallbackEntries.push(makeFallbackEntry(ref, "decode_failed"));
    return;
  }

  ctx.totalSourcePixels += header.pixels;
  ctx.totalDecodedPixels += decoded.width * decoded.height;
  ctx.hashToResult.set(digest, decoded);
  ctx.images.set(ref.url, decoded);
}

/**
 * Validates headers before pixel decoding, enforces per-image and total-save pixel
 * budgets (`VellumError`), processes images sequentially releasing each bitmap/canvas
 * immediately, deduplicates identical payloads by SHA-256, and collects fallback details
 * (#1384, #1385).
 */
export async function prepareAnnotationImagesWithBudget(
  annotations: readonly Annotation[],
  options?: StampImageBudgetOptions,
): Promise<PreparedAnnotationImagesResult> {
  const ctx: PrepareContext = {
    maxImagePixels: resolveCap(options?.maxImagePixels, MAX_STAMP_IMAGE_PIXELS),
    maxTotalImagePixels: resolveCap(options?.maxTotalImagePixels, MAX_TOTAL_STAMP_IMAGE_PIXELS),
    decodeSupported: canDecodeRasterImages(),
    images: new Map<string, DecodedRasterImage>(),
    fallbackEntries: [],
    urlToHash: new Map<string, string>(),
    hashToResult: new Map<string, DecodedRasterImage | AnnotationImageFallbackReason>(),
    deduplicatedCount: 0,
    reservedSourcePixels: 0,
    totalSourcePixels: 0,
    totalDecodedPixels: 0,
  };

  for (const ref of collectImageAnnotations(annotations)) {
    await processSingleImageRef(ctx, ref);
  }

  const result: PreparedAnnotationImagesResult = {
    images: ctx.images,
    fallbackEntries: ctx.fallbackEntries,
    deduplicatedCount: ctx.deduplicatedCount,
    totalSourcePixels: ctx.totalSourcePixels,
    totalDecodedPixels: ctx.totalDecodedPixels,
  };
  preparedImagesMeta.set(ctx.images, result);
  return result;
}
