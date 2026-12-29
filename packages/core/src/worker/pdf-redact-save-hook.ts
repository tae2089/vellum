import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { scrubAndVerifyPostRedaction } from "./pdf-redact-post-wasm-bridge.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";

export interface PendingPostSaveScrub {
  redactedFieldNames: Set<string>;
  redactedAnnotNames: Set<string>;
  pruneUnreachable: boolean;
  redactedTokens: Set<string>;
  redactionApplied: boolean;
  preserveMetadata?: boolean;
  core?: VellumCoreModule;
}

const pendingScrubs = new WeakMap<PdfiumModule, Map<number, PendingPostSaveScrub>>();
let inPostSaveScrub = false;

/** Executes `fn` while suppressing the nested `savePdfDocument` post-save scrub hook (#3968). */
export function withoutPostSaveAnnotScrub<T>(fn: () => T): T {
  const prev = inPostSaveScrub;
  inPostSaveScrub = true;
  try {
    return fn();
  } finally {
    inPostSaveScrub = prev;
  }
}

/** Registers (or merges) pending post-save annotation/struct/metadata scrub state for a PDFium doc (#3957, #3958). */
export function markDocNeedsPostSaveAnnotScrub(
  pdfium: PdfiumModule,
  docHandle: number,
  info: {
    redactedFieldNames: ReadonlySet<string>;
    redactedAnnotNames: ReadonlySet<string>;
    pruneUnreachable: boolean;
    redactedTokens?: ReadonlySet<string>;
    redactionApplied?: boolean;
    preserveMetadata?: boolean;
    core?: VellumCoreModule;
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
    existing.redactionApplied = existing.redactionApplied || Boolean(info.redactionApplied);
    if (info.preserveMetadata !== undefined) {
      existing.preserveMetadata = info.preserveMetadata;
    }
    if (info.core) existing.core = info.core;
    return;
  }
  map.set(docHandle, {
    redactedFieldNames: new Set(info.redactedFieldNames),
    redactedAnnotNames: new Set(info.redactedAnnotNames),
    pruneUnreachable: info.pruneUnreachable,
    redactedTokens: new Set(info.redactedTokens ?? []),
    redactionApplied: Boolean(info.redactionApplied),
    preserveMetadata: info.preserveMetadata,
    core: info.core,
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
    const scrubSideCopies = pending.redactionApplied || pending.redactedTokens.size > 0;
    const scrubAnnots =
      pending.pruneUnreachable ||
      pending.redactedFieldNames.size > 0 ||
      pending.redactedAnnotNames.size > 0;
    const res = scrubAndVerifyPostRedaction(
      bytes,
      {
        scrubSideCopies,
        preserveMetadata: pending.preserveMetadata === true,
        redactedTokens: scrubSideCopies ? [...pending.redactedTokens] : [],
        scrubAnnots,
        redactedFieldNames: [...pending.redactedFieldNames],
        redactedAnnotNames: [...pending.redactedAnnotNames],
        pruneUnreachableAnnots: pending.pruneUnreachable,
      },
      pending.core,
    );
    if (!res.changed || res.bytes === bytes) return rawBuffer;
    return res.bytes.buffer.slice(
      res.bytes.byteOffset,
      res.bytes.byteOffset + res.bytes.byteLength,
    ) as ArrayBuffer;
  } finally {
    inPostSaveScrub = false;
  }
}
