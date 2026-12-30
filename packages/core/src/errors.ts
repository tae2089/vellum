export type VellumErrorCode =
  | "COOP_COEP_MISSING"
  | "WASM_LOAD_FAILED"
  | "FETCH_FAILED"
  | "UNSUPPORTED_FORMAT"
  | "INVALID_PASSWORD"
  | "DOCUMENT_OPEN_FAILED"
  | "OFFICE_ENCRYPTED_UNSUPPORTED"
  | "SANDBOX_CONFIGURATION"
  | "SANDBOX_DISCONNECTED"
  | "SANDBOX_TIMEOUT"
  | "SANDBOX_REQUEST_FAILED"
  | "GLTF_RESOURCE_MISSING"
  | "OFFICE_WORKER_TIMEOUT"
  | "OFFICE_WORKER_FAILED"
  | "OFFICE_FALLBACK_LIMIT"
  | "HWP_INIT_TIMEOUT"
  | "HWP_REQUEST_TIMEOUT"
  | "HWP_REOPEN_REQUIRED"
  | "PDF_WORKER_ABORTED"
  | "PDF_WORKER_ABORTED_UNSAVED"
  | "PDF_TRAILER_LIMIT_EXCEEDED"
  | "PDF_OBJECT_NUMBER_OUT_OF_RANGE"
  | "PDF_ATTACHMENT_LIMIT_EXCEEDED"
  | "PDF_METADATA_FAILED"
  | "PDF_STRUCTURE_LIMIT_EXCEEDED"
  | "PDF_FONT_MAPPING_LIMIT_EXCEEDED"
  | "PDF_DATA_LIMIT_EXCEEDED"
  | "PDF_COLOR_LIMIT_EXCEEDED"
  | "HWP_PAGE_LIMIT"
  | "DOCUMENT_NOT_LOADED"
  | "INVALID_PAGE_INDEX"
  | "INVALID_MEASUREMENT_CALIBRATION"
  | "RENDER_FAILED"
  | "INVALID_REGEX"
  | "REGEX_LIMIT_EXCEEDED"
  | "SEARCH_FAILED"
  | "COPY_FAILED"
  | "ANNOTATION_FAILED"
  | "JPEG_STAMP_COPY_FAILED"
  | "XFDF_IMPORT_FAILED"
  | "PAGE_OPERATION_FAILED"
  | "STREAMING_MEMORY_LIMIT_EXCEEDED"
  | "UNKNOWN";

export interface VellumErrorOptions {
  cause?: unknown;
  details?: Record<string, string | number>;
}

export class VellumError extends Error {
  readonly code: VellumErrorCode;
  readonly details?: Record<string, string | number>;

  constructor(code: VellumErrorCode, message: string, options?: VellumErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "VellumError";
    this.code = code;
    this.details = options?.details;
  }
}

export function toVellumError(err: unknown): VellumError {
  if (err instanceof VellumError) {
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  return new VellumError("UNKNOWN", message, { cause: err });
}

const KNOWN_ERROR_CODES = new Set<VellumErrorCode>([
  "COOP_COEP_MISSING",
  "WASM_LOAD_FAILED",
  "FETCH_FAILED",
  "UNSUPPORTED_FORMAT",
  "INVALID_PASSWORD",
  "DOCUMENT_OPEN_FAILED",
  "OFFICE_ENCRYPTED_UNSUPPORTED",
  "SANDBOX_CONFIGURATION",
  "SANDBOX_DISCONNECTED",
  "SANDBOX_TIMEOUT",
  "SANDBOX_REQUEST_FAILED",
  "GLTF_RESOURCE_MISSING",
  "OFFICE_WORKER_TIMEOUT",
  "OFFICE_WORKER_FAILED",
  "OFFICE_FALLBACK_LIMIT",
  "HWP_INIT_TIMEOUT",
  "HWP_REQUEST_TIMEOUT",
  "HWP_REOPEN_REQUIRED",
  "PDF_WORKER_ABORTED",
  "PDF_WORKER_ABORTED_UNSAVED",
  "PDF_TRAILER_LIMIT_EXCEEDED",
  "PDF_OBJECT_NUMBER_OUT_OF_RANGE",
  "PDF_ATTACHMENT_LIMIT_EXCEEDED",
  "PDF_METADATA_FAILED",
  "PDF_STRUCTURE_LIMIT_EXCEEDED",
  "PDF_FONT_MAPPING_LIMIT_EXCEEDED",
  "PDF_DATA_LIMIT_EXCEEDED",
  "PDF_COLOR_LIMIT_EXCEEDED",
  "HWP_PAGE_LIMIT",
  "DOCUMENT_NOT_LOADED",
  "INVALID_PAGE_INDEX",
  "INVALID_MEASUREMENT_CALIBRATION",
  "RENDER_FAILED",
  "INVALID_REGEX",
  "REGEX_LIMIT_EXCEEDED",
  "SEARCH_FAILED",
  "COPY_FAILED",
  "ANNOTATION_FAILED",
  "JPEG_STAMP_COPY_FAILED",
  "XFDF_IMPORT_FAILED",
  "PAGE_OPERATION_FAILED",
  "STREAMING_MEMORY_LIMIT_EXCEEDED",
  "UNKNOWN",
]);

export interface VellumDiagnosticSummary {
  code: VellumErrorCode;
  message: string;
  locale: "ko" | "en";
}

/**
 * Produces a minimal, safe-to-share diagnostic summary containing only the canonical
 * SDK error code and its localized default message (no raw message, cause, details, or stack, #834).
 */
export function formatDiagnosticSummary(
  err: unknown,
  locale: "ko" | "en",
  resolveMessage: (code: VellumErrorCode, loc: "ko" | "en") => string,
): VellumDiagnosticSummary {
  const rawCode = err instanceof VellumError ? err.code : "UNKNOWN";
  const code: VellumErrorCode = KNOWN_ERROR_CODES.has(rawCode) ? rawCode : "UNKNOWN";
  return { code, message: resolveMessage(code, locale), locale };
}
