import type { PdfEncryptionOptions, PdfOptimizeOptions } from "./types.js";

export type AnnotationImageFallbackReason =
  "invalid_url" | "header_invalid" | "unsupported_environment" | "decode_failed" | "embed_failed";

export interface AnnotationImageFallbackEntry {
  annotationId: string;
  annotationType: "signature" | "stamp";
  pageIndex: number;
  /** 1-based page number suitable for UI display. */
  pageNumber: number;
  reason: AnnotationImageFallbackReason;
}

export interface AnnotationImageFallbackWarning {
  /** Total number of signature/stamp annotations whose image fell back or was omitted. */
  count: number;
  /** Sorted, deduplicated 1-based page numbers affected. */
  pages: number[];
  /** Sorted, deduplicated 0-based page indices affected. */
  pageIndices: number[];
  signatureCount: number;
  stampCount: number;
  /** Human-readable summary suitable for UI display. */
  message: string;
  entries: AnnotationImageFallbackEntry[];
}

export interface SaveDocumentOptions {
  /** @internal Restore the imported baseline before replaying live edits in a workspace tab. */
  workspaceBaseline?: boolean;
  /** Include SDK annotations (defaults to true when flattening, false otherwise). */
  includeAnnotations?: boolean;
  /** Flatten existing PDF annotations and, unless includeAnnotations is false, SDK marks. Does not apply redactions. */
  flatten?: boolean;
  encryption?: PdfEncryptionOptions;
  optimize?: PdfOptimizeOptions;
  /** Allow saving edits that invalidate existing digital signatures (#593). */
  allowBreakingSignatures?: boolean;
  /** Strip document encryption when saving from an unlocked password session (#534). */
  removeSecurity?: boolean;
  /**
   * Opt-in: abort save with `VellumError` (`ANNOTATION_FAILED`) if any signature
   * annotation image cannot be decoded or embedded (#1385).
   */
  abortOnSignatureImageFailure?: boolean;
  /**
   * Optional per-image decoded pixel cap for signature/stamp annotations (clamped
   * to the hard safety ceiling of 16,777,216 pixels, #1384).
   */
  maxImagePixels?: number;
  /**
   * Optional total decoded pixel budget across all unique signature/stamp images
   * in a single save (clamped to the hard safety ceiling of 33,554,432 pixels, #1384).
   */
  maxTotalImagePixels?: number;
  /** Block saving when unredacted document elements may still contain redacted information (#3966). */
  blockOnRemainingRedactionLocations?: boolean;
}

export interface SaveDocumentResult {
  pdfBytes: Uint8Array;
  imageFallbackWarning?: AnnotationImageFallbackWarning;
  deduplicatedImageCount?: number;
}

export interface SaveDocumentBufferResult {
  pdfBytes: ArrayBuffer;
  imageFallbackWarning: AnnotationImageFallbackWarning | null;
  deduplicatedImageCount: number;
}

/**
 * Formats a concise, privacy-safe summary message for UI display when
 * signature/stamp images fall back to text/border placeholders (#1385).
 */
export function formatImageFallbackWarningMessage(
  count: number,
  pages: readonly number[],
  signatureCount: number,
  stampCount: number,
): string {
  const pageList = pages.length > 0 ? pages.join(", ") : "?";
  const parts: string[] = [];
  if (signatureCount > 0) parts.push(`${signatureCount} signature`);
  if (stampCount > 0) parts.push(`${stampCount} stamp`);
  const detail = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  const noun = count === 1 ? "annotation image" : "annotation images";
  const pageNoun = pages.length === 1 ? "page" : "pages";
  return `${count} ${noun}${detail} could not be embedded and used a fallback on ${pageNoun} ${pageList}.`;
}
