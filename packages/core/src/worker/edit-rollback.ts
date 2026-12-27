import { VellumError } from "../errors.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";

export type RollbackableEditOp = "deletePage" | "mergeDocument" | "rotatePage" | "movePage";

export interface EditRollbackOptions {
  /** Return true when the error is guaranteed to have occurred before mutating the live document. */
  isPreMutation?: (err: unknown) => boolean;
  /** Runs when rolling back after a mutation failure (e.g., restore `redactedFieldNames`). */
  onRollback?: () => void;
}

/**
 * Captures the CURRENT live PDFium document bytes copied out of WASM linear memory
 * so heap growth cannot detach the snapshot and prior in-memory edits (redactions,
 * form field values, page rotations/moves/deletes) are preserved on rollback (#681, #954, #1335).
 */
export function captureLiveDocSnapshot(runtime: PdfiumRuntime): Uint8Array {
  if (typeof runtime.requireDoc === "function") {
    const { pdfium, docHandle } = runtime.requireDoc();
    if (typeof pdfium._FPDF_SaveAsCopy === "function") {
      return new Uint8Array(savePdfDocument(pdfium, docHandle));
    }
  }
  return new Uint8Array(runtime.readDocBytes());
}

/**
 * Returns true when an error is guaranteed to have happened BEFORE the live PDFium
 * document was modified, so rolling back would be unnecessary (#681).
 */
export function isPreMutationEditError(err: unknown, op: RollbackableEditOp): boolean {
  if (!(err instanceof VellumError)) return false;
  switch (op) {
    case "deletePage":
      return (
        err.code === "INVALID_PAGE_INDEX" ||
        err.message === "Cannot delete the last remaining page."
      );
    case "rotatePage":
    case "movePage":
      return err.code === "INVALID_PAGE_INDEX";
    case "mergeDocument":
      return (
        err.code === "INVALID_PASSWORD" ||
        err.code === "DOCUMENT_OPEN_FAILED" ||
        err.message === "Cannot merge document: PDF encryption status could not be determined." ||
        err.message === "Failed to import pages into document."
      );
  }
}

/**
 * Attempts to restore `snapshot` as the live document. If restoration fails, marks
 * the runtime corrupted (blocking saves/exports) and throws a clear `VellumError` (#1335).
 */
export function restoreLiveDocSnapshot(
  runtime: PdfiumRuntime,
  snapshot: Uint8Array,
  operation: string,
  cause: unknown,
): never {
  try {
    runtime.reloadPdfBytesPreservingState(snapshot);
  } catch (rollbackErr) {
    runtime.markCorrupted?.();
    const detail = rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `${operation} failed and the previous document state could not be restored. Saving is blocked until you reopen the document. (${detail})`,
      { cause },
    );
  }
  throw cause;
}

/**
 * Executes a mutating PDF worker operation with strict rollback to the live document
 * state captured immediately BEFORE the operation started (#1335).
 */
export function withEditRollback<T>(
  runtime: PdfiumRuntime,
  operation: string,
  fn: () => T,
  options?: EditRollbackOptions,
): T {
  runtime.assertNotCorrupted?.(operation);
  const snapshot = captureLiveDocSnapshot(runtime);
  try {
    return fn();
  } catch (err) {
    const corrupted = typeof runtime.isCorrupted === "function" && runtime.isCorrupted();
    if (!corrupted && options?.isPreMutation?.(err)) {
      throw err;
    }
    options?.onRollback?.();
    restoreLiveDocSnapshot(runtime, snapshot, operation, err);
  }
}
