import type { RedactionRemainingLocation } from "../annotation-types.js";
import { VellumError, type VellumErrorCode } from "../errors.js";
import type { RedactionIntegrityReport } from "../redaction-verify.js";
import { verifyRedactionIntegrity } from "../redaction-verify.js";
import { scrubRedactedAnnotDisplayData } from "./pdf-annot-redact-scrub.js";
import { scanRemainingPdfLocations } from "./pdf-redact-remaining-scan.js";
import { scrubRedactedSideCopies } from "./pdfium-redaction-metadata.js";
import type { VellumCoreModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

export interface RustPostRedactRequest {
  scrubSideCopies?: boolean;
  preserveMetadata?: boolean;
  redactedTokens?: readonly string[];
  scrubAnnots?: boolean;
  redactedFieldNames?: readonly string[];
  redactedAnnotNames?: readonly string[];
  pruneUnreachableAnnots?: boolean;
  verifyIntegrity?: boolean;
  verifyTerms?: readonly string[];
  ignoreStreamObjNums?: readonly number[];
  scanRemainingLocations?: boolean;
  excludeRemainingTerms?: readonly string[];
}

export interface RustPostRedactReport {
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  changed: boolean;
  warnings: string[];
  scrubbedThumbCount: number;
  scrubbedPieceInfoCount: number;
  scrubbedAltCount: number;
  scrubbedAnnotObjects: number;
  removedOrphans: number;
  integrity?: RedactionIntegrityReport;
  remainingLocations?: RedactionRemainingLocation[];
}

export interface PostRedactPipelineResult {
  bytes: Uint8Array;
  changed: boolean;
  warnings: string[];
  scrubbedThumbCount: number;
  scrubbedPieceInfoCount: number;
  scrubbedAltCount: number;
  scrubbedAnnotObjects: number;
  removedOrphans: number;
  integrity?: RedactionIntegrityReport;
  remainingLocations: RedactionRemainingLocation[];
}

function readU32Le(mod: VellumCoreModule, ptr: number): number {
  const b = mod.HEAPU8;
  return (
    ((b[ptr] ?? 0) |
      ((b[ptr + 1] ?? 0) << 8) |
      ((b[ptr + 2] ?? 0) << 16) |
      ((b[ptr + 3] ?? 0) << 24)) >>>
    0
  );
}

function zeroizeRegion(mod: VellumCoreModule, ptr: number, len: number): void {
  if (!ptr || len <= 0) return;
  const heap = mod.HEAPU8;
  const end = Math.min(heap.byteLength, ptr + len);
  if (end > ptr) heap.fill(0, ptr, end);
}

function zeroizeAndFree(mod: VellumCoreModule, ptr: number, len: number): void {
  if (!ptr) return;
  try {
    zeroizeRegion(mod, ptr, len);
  } finally {
    mod._free(ptr);
  }
}

function zeroizeAndFreeString(mod: VellumCoreModule, ptr: number): void {
  if (!ptr) return;
  try {
    const heap = mod.HEAPU8;
    let end = ptr;
    while (end < heap.byteLength && heap[end] !== 0) end++;
    if (end > ptr) heap.fill(0, ptr, end);
  } finally {
    mod._vellum_rs_free_string(ptr);
  }
}

export function canPostRedactViaRustWasm(core?: VellumCoreModule): core is VellumCoreModule {
  return Boolean(core?._vellum_rs_scrub_and_verify_redacted_pdf && core._vellum_rs_free_bytes);
}

/**
 * Executes single-pass post-redaction side-copy scrubbing, annotation/structure-tree cleanup,
 * classic-xref rebuild, and integrity verification inside `vellum_core.wasm` (#3968).
 * Returns `null` ONLY on FFI/allocation/JSON transport error; fail-closed PDF/security errors
 * reported by Rust throw `VellumError` outside the transport `catch`.
 */
export function runPostRedactViaRustWasm(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
  req: RustPostRedactRequest,
): { report: RustPostRedactReport; bytes: Uint8Array } | null {
  const fn = core._vellum_rs_scrub_and_verify_redacted_pdf;
  const freeBytes = core._vellum_rs_free_bytes;
  if (!fn || !freeBytes || pdfBytes.byteLength === 0) return null;

  let pdfPtr = 0;
  let reqPtr = 0;
  let reqByteLen = 0;
  let outRepPtrPtr = 0;
  let outPdfLenPtr = 0;
  let repJsonPtr = 0;
  let outPdfPtr = 0;
  let outPdfLen = 0;
  let parsed: RustPostRedactReport | null = null;
  let bytes: Uint8Array = pdfBytes;
  try {
    const reqJson = JSON.stringify({
      scrubSideCopies: Boolean(req.scrubSideCopies),
      preserveMetadata: Boolean(req.preserveMetadata),
      redactedTokens: req.redactedTokens ? [...req.redactedTokens] : [],
      scrubAnnots: Boolean(req.scrubAnnots),
      redactedFieldNames: req.redactedFieldNames ? [...req.redactedFieldNames] : [],
      redactedAnnotNames: req.redactedAnnotNames ? [...req.redactedAnnotNames] : [],
      pruneUnreachableAnnots: Boolean(req.pruneUnreachableAnnots),
      verifyIntegrity: Boolean(req.verifyIntegrity),
      verifyTerms: req.verifyTerms ? [...req.verifyTerms] : [],
      ignoreStreamObjNums: req.ignoreStreamObjNums ? [...req.ignoreStreamObjNums] : [],
      scanRemainingLocations: Boolean(req.scanRemainingLocations),
      excludeRemainingTerms: req.excludeRemainingTerms ? [...req.excludeRemainingTerms] : [],
    });
    reqByteLen = new TextEncoder().encode(reqJson).byteLength + 1;
    pdfPtr = checkedMalloc(core, pdfBytes.byteLength, "post-redact-pdf");
    core.HEAPU8.set(pdfBytes, pdfPtr);
    reqPtr = allocUtf8Checked(core, reqJson, "post-redact-req");
    outRepPtrPtr = checkedMalloc(core, 4, "post-redact-rep-ptr");
    outPdfLenPtr = checkedMalloc(core, 4, "post-redact-pdf-len");
    core.HEAPU8.fill(0, outRepPtrPtr, outRepPtrPtr + 4);
    core.HEAPU8.fill(0, outPdfLenPtr, outPdfLenPtr + 4);

    outPdfPtr = fn(pdfPtr, pdfBytes.byteLength, reqPtr, outRepPtrPtr, outPdfLenPtr);
    repJsonPtr = readU32Le(core, outRepPtrPtr);
    outPdfLen = readU32Le(core, outPdfLenPtr);
    if (!repJsonPtr) return null;

    parsed = JSON.parse(core.UTF8ToString(repJsonPtr)) as RustPostRedactReport;
    if (parsed.ok && parsed.changed && outPdfPtr && outPdfLen > 0) {
      bytes = new Uint8Array(core.HEAPU8.slice(outPdfPtr, outPdfPtr + outPdfLen));
    }
  } catch {
    return null;
  } finally {
    if (outPdfPtr) {
      zeroizeRegion(core, outPdfPtr, outPdfLen);
      freeBytes(outPdfPtr, outPdfLen);
    }
    zeroizeAndFreeString(core, repJsonPtr);
    zeroizeAndFree(core, outPdfLenPtr, 4);
    zeroizeAndFree(core, outRepPtrPtr, 4);
    zeroizeAndFree(core, reqPtr, reqByteLen);
    zeroizeAndFree(core, pdfPtr, pdfBytes.byteLength);
  }

  if (!parsed) return null;
  if (!parsed.ok) {
    throw new VellumError(
      (parsed.errorCode as VellumErrorCode | undefined) ?? "PAGE_OPERATION_FAILED",
      parsed.errorMessage ?? "Post-redaction scrub failed.",
    );
  }
  return { report: parsed, bytes };
}

/**
 * Unified single-pass post-redaction scrub & integrity verification entry point (#3968).
 * Uses `vellum_core.wasm` when `core` exposes `_vellum_rs_scrub_and_verify_redacted_pdf`,
 * falling back to the TypeScript multi-pass implementation otherwise.
 */
export function scrubAndVerifyPostRedaction(
  pdfBytes: Uint8Array,
  req: RustPostRedactRequest,
  core?: VellumCoreModule,
): PostRedactPipelineResult {
  if (canPostRedactViaRustWasm(core)) {
    const wasmOut = runPostRedactViaRustWasm(core, pdfBytes, req);
    if (wasmOut) {
      return {
        bytes: wasmOut.bytes,
        changed: wasmOut.report.changed,
        warnings: wasmOut.report.warnings,
        scrubbedThumbCount: wasmOut.report.scrubbedThumbCount,
        scrubbedPieceInfoCount: wasmOut.report.scrubbedPieceInfoCount,
        scrubbedAltCount: wasmOut.report.scrubbedAltCount,
        scrubbedAnnotObjects: wasmOut.report.scrubbedAnnotObjects,
        removedOrphans: wasmOut.report.removedOrphans,
        integrity: wasmOut.report.integrity,
        remainingLocations: wasmOut.report.remainingLocations ?? [],
      };
    }
  }
  let cur: Uint8Array = pdfBytes;
  let warnings: string[] = [];
  let scrubbedThumbCount = 0;
  let scrubbedPieceInfoCount = 0;
  let scrubbedAltCount = 0;
  let scrubbedAnnotObjects = 0;
  let removedOrphans = 0;
  if (req.scrubSideCopies) {
    const side = scrubRedactedSideCopies(cur, req.redactedTokens ?? [], {
      preserveMetadata: req.preserveMetadata,
    });
    cur = side.bytes;
    warnings = side.warnings;
    scrubbedThumbCount = side.scrubbedThumbCount;
    scrubbedPieceInfoCount = side.scrubbedPieceInfoCount;
    scrubbedAltCount = side.scrubbedAltCount;
  }
  if (req.scrubAnnots) {
    const annot = scrubRedactedAnnotDisplayData(cur, {
      redactedFieldNames: new Set(req.redactedFieldNames ?? []),
      redactedAnnotNames: new Set(req.redactedAnnotNames ?? []),
      pruneUnreachable: req.pruneUnreachableAnnots,
    });
    cur = annot.bytes;
    scrubbedAnnotObjects = annot.scrubbedObjects;
    removedOrphans = annot.removedOrphans;
  }
  const integrity = req.verifyIntegrity
    ? verifyRedactionIntegrity(cur, req.verifyTerms ?? [])
    : undefined;
  const remainingLocations = req.scanRemainingLocations
    ? scanRemainingPdfLocations(cur, req.redactedTokens ?? [], req.excludeRemainingTerms)
    : [];
  return {
    bytes: cur,
    changed: cur !== pdfBytes,
    warnings,
    scrubbedThumbCount,
    scrubbedPieceInfoCount,
    scrubbedAltCount,
    scrubbedAnnotObjects,
    removedOrphans,
    integrity,
    remainingLocations,
  };
}
