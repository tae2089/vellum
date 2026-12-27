import { VellumError } from "../errors.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import {
  type AnnotationImageFallbackEntry,
  type AnnotationImageFallbackWarning,
  formatImageFallbackWarningMessage,
  type SaveDocumentOptions,
} from "../save-types.js";

let lastSaveFallbackWarning: AnnotationImageFallbackWarning | null = null;

export function setLastSaveImageFallbackWarning(
  warning: AnnotationImageFallbackWarning | null,
): void {
  lastSaveFallbackWarning = warning;
}

export function getLastSaveImageFallbackWarning(): AnnotationImageFallbackWarning | null {
  return lastSaveFallbackWarning;
}

export function buildImageFallbackWarning(
  entries: readonly AnnotationImageFallbackEntry[],
): AnnotationImageFallbackWarning | null {
  if (entries.length === 0) return null;
  const pageIndexSet = new Set<number>();
  let signatureCount = 0;
  let stampCount = 0;
  for (const entry of entries) {
    pageIndexSet.add(entry.pageIndex);
    if (entry.annotationType === "signature") signatureCount++;
    else stampCount++;
  }
  const pageIndices = [...pageIndexSet].sort((a, b) => a - b);
  const pages = pageIndices.map((idx) => idx + 1);
  return {
    count: entries.length,
    pages,
    pageIndices,
    signatureCount,
    stampCount,
    message: formatImageFallbackWarningMessage(entries.length, pages, signatureCount, stampCount),
    entries: [...entries],
  };
}

export function assertNoAbortedSignatureFallbacks(
  warning: AnnotationImageFallbackWarning | null,
  options?: SaveDocumentOptions,
): void {
  if (!warning || !options?.abortOnSignatureImageFailure) return;
  const sigEntries = warning.entries.filter((e) => e.annotationType === "signature");
  if (sigEntries.length === 0) return;
  const pages = [...new Set(sigEntries.map((e) => e.pageNumber))].sort((a, b) => a - b);
  throw new VellumError(
    "ANNOTATION_FAILED",
    `Save aborted: ${sigEntries.length} signature image(s) could not be embedded on page(s) ${pages.join(", ")}.`,
    {
      details: {
        failedSignatureCount: sigEntries.length,
        pages: pages.join(","),
        reason: sigEntries[0]?.reason ?? "decode_failed",
      },
    },
  );
}

/**
 * Emits a `vellum-image-fallback` CustomEvent when a host EventTarget is present,
 * matching the `vellum-pending-redactions` UI notification pattern (#1385).
 */
export function notifyImageFallbackWarning(
  warning: AnnotationImageFallbackWarning | null,
  host: EventTarget | null | undefined = typeof globalThis !== "undefined" &&
  "dispatchEvent" in globalThis
    ? (globalThis as unknown as EventTarget)
    : null,
): void {
  if (!warning || !host || typeof CustomEvent !== "function") return;
  host.dispatchEvent(
    new CustomEvent<AnnotationImageFallbackWarning>("vellum-image-fallback", {
      detail: warning,
      bubbles: true,
      composed: true,
    }),
  );
}

/**
 * Deduplicates identical embedded image XObject streams inside an unencrypted saved PDF
 * when multiple annotations share the same image (#1384).
 */
export function deduplicateSavedPdfImages(
  pdfBytes: Uint8Array,
  duplicateHintCount: number,
  hasEncryption: boolean,
): { bytes: Uint8Array; deduplicatedStreamCount: number } {
  if (hasEncryption || duplicateHintCount <= 0) {
    return { bytes: pdfBytes, deduplicatedStreamCount: 0 };
  }
  try {
    const result = optimizePdfBytes(pdfBytes, {
      removeUnusedObjects: false,
      deduplicateStreams: true,
    });
    return {
      bytes: result.bytes,
      deduplicatedStreamCount: result.deduplicatedStreamCount ?? 0,
    };
  } catch {
    return { bytes: pdfBytes, deduplicatedStreamCount: 0 };
  }
}
