import { markDocNeedsPagesResourceScrub } from "./pdf-type3-classic-rebuild.js";
import type { Type3BatchPageInput, Type3BatchStreamRedactResult } from "./pdf-type3-page-redact.js";
import { type Type3BatchVerifyTarget, verifyAndImportType3Batch } from "./pdf-type3-page-verify.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

export interface RustType3PageSucceeded {
  pageIndex: number;
  removedCount: number;
  droppedTextCount: number;
  droppedInFormCount: number;
}

export interface RustType3BatchMeta {
  succeeded: RustType3PageSucceeded[];
  fallbackPages: number[];
  affectedPages: number[];
  hadPagesResources: boolean;
  fallbackContentObjNums: number[];
}

export interface RustType3BatchOutput {
  meta: RustType3BatchMeta;
  pdfBytes: Uint8Array;
}

export interface RustType3PageTarget {
  pageIndex: number;
  boxes: readonly PdfBox[];
  pageTokens: readonly string[];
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

export function canRedactType3BatchViaRustWasm(core?: VellumCoreModule): boolean {
  return Boolean(core?._vellum_rs_redact_type3_pages_batch && core._vellum_rs_free_bytes);
}

export function canScrubPagesTreeViaRustWasm(core?: VellumCoreModule): boolean {
  return Boolean(core?._vellum_rs_scrub_pages_tree_resources && core._vellum_rs_free_bytes);
}

/**
 * Executes single-pass multi-page Type 3 content-stream redaction, CMap/resource pruning,
 * and classic-xref PDF rewrite inside `vellum_core.wasm` (#3956). Returns `null` on ABI or
 * JSON error so the caller fails closed cleanly.
 */
export function tryRedactType3BatchViaRustWasm(
  core: VellumCoreModule,
  sourceBytes: Uint8Array,
  targets: readonly RustType3PageTarget[],
): RustType3BatchOutput | null {
  const fn = core._vellum_rs_redact_type3_pages_batch;
  const freeBytes = core._vellum_rs_free_bytes;
  if (!fn || !freeBytes || sourceBytes.byteLength === 0 || targets.length === 0) {
    return null;
  }

  let pdfPtr = 0;
  let reqPtr = 0;
  let reqByteLen = 0;
  let outMetaPtrPtr = 0;
  let outPdfLenPtr = 0;
  let metaJsonPtr = 0;
  let outPdfPtr = 0;
  let outPdfLen = 0;
  try {
    const reqJson = JSON.stringify({ targets });
    reqByteLen = new TextEncoder().encode(reqJson).byteLength + 1;
    pdfPtr = checkedMalloc(core, sourceBytes.byteLength, "type3-batch-pdf");
    core.HEAPU8.set(sourceBytes, pdfPtr);
    reqPtr = allocUtf8Checked(core, reqJson, "type3-batch-req");
    outMetaPtrPtr = checkedMalloc(core, 4, "type3-batch-meta-ptr");
    outPdfLenPtr = checkedMalloc(core, 4, "type3-batch-pdf-len");
    core.HEAPU8.fill(0, outMetaPtrPtr, outMetaPtrPtr + 4);
    core.HEAPU8.fill(0, outPdfLenPtr, outPdfLenPtr + 4);

    outPdfPtr = fn(pdfPtr, sourceBytes.byteLength, reqPtr, outMetaPtrPtr, outPdfLenPtr);
    metaJsonPtr = readU32Le(core, outMetaPtrPtr);
    outPdfLen = readU32Le(core, outPdfLenPtr);
    if (!metaJsonPtr) return null;

    const meta = JSON.parse(core.UTF8ToString(metaJsonPtr)) as RustType3BatchMeta;
    const pdfBytes =
      outPdfPtr && outPdfLen > 0
        ? new Uint8Array(core.HEAPU8.slice(outPdfPtr, outPdfPtr + outPdfLen))
        : new Uint8Array(0);
    return { meta, pdfBytes };
  } catch {
    return null;
  } finally {
    if (outPdfPtr) {
      zeroizeRegion(core, outPdfPtr, outPdfLen);
      freeBytes(outPdfPtr, outPdfLen);
    }
    zeroizeAndFreeString(core, metaJsonPtr);
    zeroizeAndFree(core, outPdfLenPtr, 4);
    zeroizeAndFree(core, outMetaPtrPtr, 4);
    zeroizeAndFree(core, reqPtr, reqByteLen);
    zeroizeAndFree(core, pdfPtr, sourceBytes.byteLength);
  }
}

/**
 * Strips stale `/Type /Pages /Resources` entries inside `vellum_core.wasm` when every page
 * already has materialized `/Resources`. Returns `null` when no scrub is needed.
 */
export function scrubPagesTreeResourcesViaRustWasm(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
): Uint8Array | null {
  const fn = core._vellum_rs_scrub_pages_tree_resources;
  const freeBytes = core._vellum_rs_free_bytes;
  if (!fn || !freeBytes || pdfBytes.byteLength === 0) return null;

  let pdfPtr = 0;
  let outLenPtr = 0;
  let outPtr = 0;
  let outLen = 0;
  try {
    pdfPtr = checkedMalloc(core, pdfBytes.byteLength, "type3-scrub-pdf");
    core.HEAPU8.set(pdfBytes, pdfPtr);
    outLenPtr = checkedMalloc(core, 4, "type3-scrub-len");
    core.HEAPU8.fill(0, outLenPtr, outLenPtr + 4);

    outPtr = fn(pdfPtr, pdfBytes.byteLength, outLenPtr);
    outLen = readU32Le(core, outLenPtr);
    if (!outPtr || outLen <= 0) return null;
    return new Uint8Array(core.HEAPU8.slice(outPtr, outPtr + outLen));
  } catch {
    return null;
  } finally {
    if (outPtr) {
      zeroizeRegion(core, outPtr, outLen);
      freeBytes(outPtr, outLen);
    }
    zeroizeAndFree(core, outLenPtr, 4);
    zeroizeAndFree(core, pdfPtr, pdfBytes.byteLength);
  }
}

/**
 * Runs the Rust WASM Type 3 batch redactor and feeds the rewritten candidate bytes through
 * PDFium verification, `verifyRedactionIntegrity`, and page import (#3956).
 */
export function runRustWasmType3Batch(
  pdfium: PdfiumModule,
  docHandle: number,
  sourceBytes: Uint8Array,
  targets: readonly Type3BatchPageInput[],
  core: VellumCoreModule,
  password?: string,
  beforeCommit?: () => void,
  preserveMetadata = false,
  reloadDocBytes?: (bytes: Uint8Array) => number,
): Type3BatchStreamRedactResult | null {
  const wasmOut = tryRedactType3BatchViaRustWasm(
    core,
    sourceBytes,
    targets.map((t) => ({ pageIndex: t.pageIndex, boxes: t.boxes, pageTokens: t.pageTokens })),
  );
  if (!wasmOut) return null;
  const targetByPage = new Map(targets.map((t) => [t.pageIndex, t]));
  const fallbackTargets = wasmOut.meta.fallbackPages
    .map((p) => targetByPage.get(p))
    .filter((t): t is Type3BatchPageInput => Boolean(t));
  const stagedSucceeded: Type3BatchVerifyTarget[] = [];
  for (const s of wasmOut.meta.succeeded) {
    const t = targetByPage.get(s.pageIndex);
    if (!t) continue;
    stagedSucceeded.push({
      pageIndex: t.pageIndex,
      boxes: t.boxes,
      expectation: t.expectation,
      pageTokens: t.pageTokens,
      removedCount: s.removedCount,
      droppedTextCount: s.droppedTextCount,
      droppedInFormCount: s.droppedInFormCount,
    });
  }
  if (stagedSucceeded.length === 0 || wasmOut.pdfBytes.byteLength === 0) {
    return { succeeded: new Map(), fallbackTargets };
  }
  const verified = verifyAndImportType3Batch(
    pdfium,
    docHandle,
    sourceBytes,
    wasmOut.pdfBytes,
    stagedSucceeded,
    wasmOut.meta.affectedPages,
    password,
    beforeCommit,
    new Set(wasmOut.meta.fallbackContentObjNums),
    core,
    preserveMetadata,
    reloadDocBytes,
  );
  if (!verified) return { succeeded: new Map(), fallbackTargets: [...targets] };
  if (!reloadDocBytes && wasmOut.meta.hadPagesResources) {
    markDocNeedsPagesResourceScrub(pdfium, docHandle, core);
  }
  return { succeeded: verified, fallbackTargets };
}
