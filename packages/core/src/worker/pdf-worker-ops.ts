import { type PdfComplianceReport, validatePdfCompliance } from "../compliance.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import { convertToPdfA2b, type PdfAConvertOptions } from "../pdfa-converter.js";
import type { PdfOptimizeOptions } from "../types.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import { scrubRedactedFieldValues } from "./pdfium-redaction-scrub.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import type { VellumCoreModule } from "./pdfium-types.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";
import { validatePdfComplianceViaRust } from "./security-bridge.js";

function toTransferableBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Validates PDF/A & PDF/UA compliance using the Rust WASM module when available,
 * falling back cleanly to the pure-TS compliance scanner otherwise.
 */
export function runWorkerValidateCompliance(
  core: VellumCoreModule | null,
  pdfBytes: Uint8Array,
): PdfComplianceReport {
  if (core && typeof core._vellum_rs_validate_pdf_compliance === "function") {
    return validatePdfComplianceViaRust(core, pdfBytes);
  }
  return validatePdfCompliance(pdfBytes);
}

export function runWorkerOptimizeDocument(
  pdfBytes: Uint8Array,
  options?: PdfOptimizeOptions,
): {
  pdfBytes: ArrayBuffer;
  originalSize: number;
  optimizedSize: number;
  removedObjectCount: number;
  deduplicatedStreamCount: number;
  linearized: boolean;
} {
  const result = optimizePdfBytes(pdfBytes, options);
  return {
    pdfBytes: toTransferableBuffer(result.bytes),
    originalSize: result.originalSize,
    optimizedSize: result.optimizedSize,
    removedObjectCount: result.removedObjectCount,
    deduplicatedStreamCount: result.deduplicatedStreamCount ?? 0,
    linearized: result.linearized,
  };
}

export function runWorkerConvertToPdfA2b(
  pdfBytes: Uint8Array,
  options?: PdfAConvertOptions,
): {
  pdfBytes: ArrayBuffer;
  part: "2";
  conformance: "B";
  language: string;
  strippedEncrypt: boolean;
  strippedActionsCount: number;
  report: PdfComplianceReport;
} {
  const result = convertToPdfA2b(pdfBytes, options);
  return {
    pdfBytes: toTransferableBuffer(result.bytes),
    part: result.part,
    conformance: result.conformance,
    language: result.language,
    strippedEncrypt: result.strippedEncrypt,
    strippedActionsCount: result.strippedActionsCount,
    report: result.report,
  };
}

/** Reads live PDFium document bytes (including unsaved edits & redaction scrub) (#431, #531). */
export function readCurrentDocBytes(
  runtime: PdfiumRuntime,
  redactedFieldNames?: ReadonlySet<string>,
): Uint8Array {
  let bytes: Uint8Array;
  if (typeof runtime.requireDoc === "function") {
    const { pdfium, docHandle } = runtime.requireDoc();
    bytes =
      typeof pdfium._FPDF_SaveAsCopy === "function"
        ? new Uint8Array(savePdfDocument(pdfium, docHandle))
        : runtime.readDocBytes();
  } else {
    bytes = runtime.readDocBytes();
  }
  return redactedFieldNames && redactedFieldNames.size > 0
    ? scrubRedactedFieldValues(bytes, redactedFieldNames)
    : bytes;
}

/**
 * Handles Worker-offloaded heavy PDF operations (`validateCompliance`, `optimizeDocument`,
 * `convertToPdfA2b`) using zero-copy `Transferable` buffers and scrubbed live bytes (#431, #531).
 */
export function handlePdfWorkerOffloadOp(
  runtime: PdfiumRuntime,
  request: WorkerRequest,
  postMessage: (msg: WorkerResponse, transfer?: Transferable[]) => void,
  redactedFieldNames?: ReadonlySet<string>,
): boolean {
  if (request.type === "validateCompliance") {
    const report = runWorkerValidateCompliance(
      runtime.getCore(),
      readCurrentDocBytes(runtime, redactedFieldNames),
    );
    postMessage({ id: request.id, ok: true, type: "validateCompliance", report });
    return true;
  }
  if (request.type === "optimizeDocument") {
    const result = runWorkerOptimizeDocument(
      readCurrentDocBytes(runtime, redactedFieldNames),
      request.options,
    );
    postMessage({ id: request.id, ok: true, type: "optimizeDocument", ...result }, [
      result.pdfBytes,
    ]);
    return true;
  }
  if (request.type === "convertToPdfA2b") {
    const result = runWorkerConvertToPdfA2b(
      readCurrentDocBytes(runtime, redactedFieldNames),
      request.options,
    );
    postMessage({ id: request.id, ok: true, type: "convertToPdfA2b", ...result }, [
      result.pdfBytes,
    ]);
    return true;
  }
  return false;
}
