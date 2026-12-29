import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { scrubRedactedAnnotDisplayData } from "./pdf-annot-redact-scrub.js";
import { scrubRedactedSideCopies } from "./pdfium-redaction-metadata.js";
import type { PdfiumModule } from "./pdfium-types.js";

export interface PendingPostSaveScrub {
  redactedFieldNames: Set<string>;
  redactedAnnotNames: Set<string>;
  pruneUnreachable: boolean;
  redactedTokens: Set<string>;
}

const pendingScrubs = new WeakMap<PdfiumModule, Map<number, PendingPostSaveScrub>>();
let inPostSaveScrub = false;

/** Registers (or merges) pending post-save annotation/struct/metadata scrub state for a PDFium doc (#3957, #3958). */
export function markDocNeedsPostSaveAnnotScrub(
  pdfium: PdfiumModule,
  docHandle: number,
  info: {
    redactedFieldNames: ReadonlySet<string>;
    redactedAnnotNames: ReadonlySet<string>;
    pruneUnreachable: boolean;
    redactedTokens?: ReadonlySet<string>;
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
    if (info.redactedTokens) {
      for (const t of info.redactedTokens) existing.redactedTokens.add(t);
    }
    existing.pruneUnreachable = existing.pruneUnreachable || info.pruneUnreachable;
    return;
  }
  map.set(docHandle, {
    redactedFieldNames: new Set(info.redactedFieldNames),
    redactedAnnotNames: new Set(info.redactedAnnotNames),
    pruneUnreachable: info.pruneUnreachable,
    redactedTokens: new Set(info.redactedTokens ?? []),
  });
}

/** Clears stale scrub metadata when a WASM document handle address is newly loaded. */
export function clearDocPendingPostSaveScrub(pdfium: PdfiumModule, docHandle: number): void {
  pendingScrubs.get(pdfium)?.delete(docHandle);
}

/** Applies any registered post-save metadata & annotation/struct cleanup to unencrypted saved bytes. */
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
    let cur: Uint8Array = bytes;
    if (pending.redactedTokens.size > 0) {
      cur = scrubRedactedSideCopies(cur, [...pending.redactedTokens]).bytes;
    }
    if (
      pending.pruneUnreachable ||
      pending.redactedFieldNames.size > 0 ||
      pending.redactedAnnotNames.size > 0
    ) {
      cur = scrubRedactedAnnotDisplayData(cur, pending).bytes;
    }
    if (cur === bytes) return rawBuffer;
    return cur.buffer.slice(cur.byteOffset, cur.byteOffset + cur.byteLength) as ArrayBuffer;
  } finally {
    inPostSaveScrub = false;
  }
}
