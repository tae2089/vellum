import { type PdfComplianceReport, validatePdfCompliance } from "../compliance.js";
import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { detectPdfEncryptionState, hasPdfByteToken } from "../pdf-object-parser.js";
import { optimizePdfBytes } from "../pdf-optimizer.js";
import { convertToPdfA2b, type PdfAConvertOptions } from "../pdfa-converter.js";
import type { PdfOptimizeOptions } from "../types.js";
import { decryptToPlainBytes, resolveScrubReEncryptOptions } from "./pdf-worker-save.js";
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
  // The native scanner reads physical definitions in file order. Delegate
  // revisions and object streams to the SDK's object resolver instead.
  if (
    core &&
    typeof core._vellum_rs_validate_pdf_compliance === "function" &&
    !hasPdfByteToken(pdfBytes, "/Prev") &&
    !hasPdfByteToken(pdfBytes, "/ObjStm") &&
    !hasPdfByteToken(pdfBytes, "/XRef")
  ) {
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
  options?: { allowEncryptedSkipScrub?: boolean },
): Uint8Array {
  runtime.assertNotCorrupted?.("read document bytes");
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
  const hasRedactions = Boolean(redactedFieldNames && redactedFieldNames.size > 0);
  if (!redactedFieldNames || !hasRedactions) return bytes;
  const encState = detectPdfEncryptionState(bytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot scrub redacted field values: PDF encryption status could not be determined.",
    );
  }
  if (encState === "encrypted" && options?.allowEncryptedSkipScrub) return bytes;
  return scrubRedactedFieldValues(bytes, redactedFieldNames);
}

function runWorkerOptimizeLive(
  runtime: PdfiumRuntime,
  options: PdfOptimizeOptions | undefined,
  redactedFieldNames?: ReadonlySet<string>,
) {
  const bytes = readCurrentDocBytes(runtime, redactedFieldNames, { allowEncryptedSkipScrub: true });
  const hasRedactions = Boolean(redactedFieldNames && redactedFieldNames.size > 0);
  if (redactedFieldNames && hasRedactions && detectPdfEncryptionState(bytes) === "encrypted") {
    const { pdfium, docHandle } = runtime.requireDoc();
    const pwd = runtime.getPassword();
    const reEncryptOpts = resolveScrubReEncryptOptions(bytes, pwd, undefined);
    const plain = scrubRedactedFieldValues(
      decryptToPlainBytes(pdfium, docHandle, bytes, pwd),
      redactedFieldNames,
    );
    const opt = optimizePdfBytes(plain, options);
    const reEnc = encryptPdfBytes(opt.bytes, reEncryptOpts).bytes;
    return {
      pdfBytes: toTransferableBuffer(reEnc),
      originalSize: bytes.byteLength,
      optimizedSize: reEnc.byteLength,
      removedObjectCount: opt.removedObjectCount,
      deduplicatedStreamCount: opt.deduplicatedStreamCount ?? 0,
      linearized: opt.linearized,
    };
  }
  return runWorkerOptimizeDocument(bytes, options);
}

/**
 * Handles Worker-offloaded heavy PDF operations (`validateCompliance`, `optimizeDocument`,
 * `convertToPdfA2b`) using zero-copy `Transferable` buffers and scrubbed live bytes (#431, #531, #685).
 */
export function handlePdfWorkerOffloadOp(
  runtime: PdfiumRuntime,
  request: WorkerRequest,
  postMessage: (msg: WorkerResponse, transfer?: Transferable[]) => void,
  redactedFieldNames?: ReadonlySet<string>,
): boolean {
  if (request.type === "validateCompliance") {
    runtime.assertNotCorrupted?.("validate compliance");
    const bytes = readCurrentDocBytes(runtime, redactedFieldNames, {
      allowEncryptedSkipScrub: true,
    });
    const report = runWorkerValidateCompliance(runtime.getCore(), bytes);
    postMessage({ id: request.id, ok: true, type: "validateCompliance", report });
    return true;
  }
  if (request.type === "optimizeDocument") {
    runtime.assertNotCorrupted?.("optimize document");
    const result = runWorkerOptimizeLive(runtime, request.options, redactedFieldNames);
    postMessage({ id: request.id, ok: true, type: "optimizeDocument", ...result }, [
      result.pdfBytes,
    ]);
    return true;
  }
  if (request.type === "convertToPdfA2b") {
    runtime.assertNotCorrupted?.("convert document to PDF/A-2b");
    const bytes = readCurrentDocBytes(runtime, redactedFieldNames, {
      allowEncryptedSkipScrub: true,
    });
    const result = runWorkerConvertToPdfA2b(bytes, request.options);
    postMessage({ id: request.id, ok: true, type: "convertToPdfA2b", ...result }, [
      result.pdfBytes,
    ]);
    return true;
  }
  return false;
}
