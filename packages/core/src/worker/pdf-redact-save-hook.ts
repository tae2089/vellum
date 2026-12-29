import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { scrubRedactedAnnotDisplayData } from "./pdf-annot-redact-scrub.js";
import type { PdfiumModule } from "./pdfium-types.js";

export interface PendingPostSaveScrub {
  redactedFieldNames: Set<string>;
  redactedAnnotNames: Set<string>;
  pruneUnreachable: boolean;
}

const pendingScrubs = new WeakMap<PdfiumModule, Map<number, PendingPostSaveScrub>>();
let inPostSaveScrub = false;

/** Registers (or merges) pending post-save annotation/struct scrub state for a PDFium doc (#3958). */
export function markDocNeedsPostSaveAnnotScrub(
  pdfium: PdfiumModule,
  docHandle: number,
  info: {
    redactedFieldNames: ReadonlySet<string>;
    redactedAnnotNames: ReadonlySet<string>;
    pruneUnreachable: boolean;
  },
): void {
  let map = pendingScrubs.get(pdfium);
  if (!map) {
    map = new Map();
    pendingScrubs.set(pdfium, map);
  }
  const existing = map.get(docHandle);
  if (existing) {
    for (const f of info.redactedFieldNames) existing.redactedFieldNames.add(f);
    for (const n of info.redactedAnnotNames) existing.redactedAnnotNames.add(n);
    existing.pruneUnreachable = existing.pruneUnreachable || info.pruneUnreachable;
    return;
  }
  map.set(docHandle, {
    redactedFieldNames: new Set(info.redactedFieldNames),
    redactedAnnotNames: new Set(info.redactedAnnotNames),
    pruneUnreachable: info.pruneUnreachable,
  });
}

/** Clears stale scrub metadata when a WASM document handle address is newly loaded. */
export function clearDocPendingPostSaveScrub(pdfium: PdfiumModule, docHandle: number): void {
  pendingScrubs.get(pdfium)?.delete(docHandle);
}

/** Applies any registered post-save annotation/struct cleanup to unencrypted saved bytes. */
export function maybeScrubSavedRedactedAnnots(
  pdfium: PdfiumModule,
  docHandle: number,
  rawBuffer: ArrayBuffer,
): ArrayBuffer {
  if (inPostSaveScrub) return rawBuffer;
  const pending = pendingScrubs.get(pdfium)?.get(docHandle);
  if (!pending) return rawBuffer;
  const bytes = new Uint8Array(rawBuffer);
  if (detectPdfEncryptionState(bytes) !== "unencrypted") return rawBuffer;
  inPostSaveScrub = true;
  try {
    const cleaned = scrubRedactedAnnotDisplayData(bytes, pending).bytes;
    if (cleaned === bytes) return rawBuffer;
    return cleaned.buffer.slice(
      cleaned.byteOffset,
      cleaned.byteOffset + cleaned.byteLength,
    ) as ArrayBuffer;
  } finally {
    inPostSaveScrub = false;
  }
}
