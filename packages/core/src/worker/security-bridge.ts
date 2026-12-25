import type { PdfComplianceReport } from "../compliance.js";
import type { PdfSignatureReport, SignatureVerifyOptions } from "../types.js";
import type { VellumCoreModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

const EMPTY_REPORT: PdfSignatureReport = {
  hasSignatures: false,
  allValidStructure: false,
  allCryptographicallyVerified: false,
  signatures: [],
};

export interface ContentStreamRedactionResult {
  stream: string;
  replacements: number;
}

function formatUtcTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

export function verifyPdfSignaturesViaRust(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
  options?: SignatureVerifyOptions,
): PdfSignatureReport {
  if (pdfBytes.byteLength === 0) {
    return EMPTY_REPORT;
  }
  const ptr = checkedMalloc(core, pdfBytes.byteLength, "signature verification PDF bytes");
  let fpsPtr = 0;
  let nowPtr = 0;
  let outPtr = 0;
  try {
    core.HEAPU8.set(pdfBytes, ptr);
    if (typeof core._vellum_rs_verify_pdf_signatures_with_options === "function") {
      const fpsCsv = (options?.trustedRootFingerprints ?? []).join(",");
      const nowUtc = options?.nowUtc ?? formatUtcTimestamp();
      fpsPtr = allocUtf8Checked(core, fpsCsv, "trusted root fingerprints");
      nowPtr = allocUtf8Checked(core, nowUtc, "signature verify timestamp");
      outPtr = core._vellum_rs_verify_pdf_signatures_with_options(
        ptr,
        pdfBytes.byteLength,
        fpsPtr,
        nowPtr,
      );
    } else {
      outPtr = core._vellum_rs_verify_pdf_signatures(ptr, pdfBytes.byteLength);
    }
    if (!outPtr) {
      return EMPTY_REPORT;
    }
    const raw = core.UTF8ToString(outPtr);
    return JSON.parse(raw) as PdfSignatureReport;
  } finally {
    if (outPtr) core._vellum_rs_free_string(outPtr);
    if (nowPtr) core._free(nowPtr);
    if (fpsPtr) core._free(fpsPtr);
    core._free(ptr);
  }
}

const EMPTY_COMPLIANCE_REPORT: PdfComplianceReport = {
  isPdfaCompliant: false,
  isPdfuaCompliant: false,
  hasXmpMetadata: false,
  hasOutputIntents: false,
  fontDescriptorCount: 0,
  embeddedFontCount: 0,
  hasStructTreeRoot: false,
  isMarked: false,
  hasDocumentLang: false,
  figureCount: 0,
  figureMissingAltCount: 0,
  issues: [],
};

export function validatePdfComplianceViaRust(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
): PdfComplianceReport {
  if (pdfBytes.byteLength === 0) {
    return EMPTY_COMPLIANCE_REPORT;
  }
  const ptr = checkedMalloc(core, pdfBytes.byteLength, "compliance check PDF bytes");
  let outPtr = 0;
  try {
    core.HEAPU8.set(pdfBytes, ptr);
    outPtr = core._vellum_rs_validate_pdf_compliance(ptr, pdfBytes.byteLength);
    if (!outPtr) {
      return EMPTY_COMPLIANCE_REPORT;
    }
    const raw = core.UTF8ToString(outPtr);
    return JSON.parse(raw) as PdfComplianceReport;
  } finally {
    if (outPtr) {
      core._vellum_rs_free_string(outPtr);
    }
    core._free(ptr);
  }
}

export interface DuplicateStreamMapping {
  duplicateObj: number;
  canonicalObj: number;
  sha256: string;
}

export interface PdfGcReport {
  totalObjects: number;
  reachableObjects: number;
  unreachableObjectNumbers: number[];
  duplicateStreams: DuplicateStreamMapping[];
}

/**
 * Analyzes indirect PDF objects for reachability GC and SHA-256 duplicate streams via
 * Rust WASM. Returns `null` when running against an older prebuilt `.wasm` lacking the symbol.
 */
export function analyzePdfGcViaRust(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
): PdfGcReport | null {
  if (pdfBytes.byteLength === 0 || typeof core._vellum_rs_analyze_pdf_gc !== "function") {
    return null;
  }
  const ptr = checkedMalloc(core, pdfBytes.byteLength, "PDF GC analysis bytes");
  let outPtr = 0;
  try {
    core.HEAPU8.set(pdfBytes, ptr);
    outPtr = core._vellum_rs_analyze_pdf_gc(ptr, pdfBytes.byteLength);
    if (!outPtr) return null;
    return JSON.parse(core.UTF8ToString(outPtr)) as PdfGcReport;
  } finally {
    if (outPtr) core._vellum_rs_free_string(outPtr);
    core._free(ptr);
  }
}

export function redactContentStreamViaRust(
  core: VellumCoreModule,
  stream: string,
  target: string,
): ContentStreamRedactionResult {
  if (!target) {
    return { stream, replacements: 0 };
  }
  const streamPtr = allocUtf8Checked(core, stream, "content stream");
  const targetPtr = allocUtf8Checked(core, target, "redaction target");
  let outPtr = 0;
  try {
    outPtr = core._vellum_rs_redact_content_stream(streamPtr, targetPtr);
    if (!outPtr) {
      return { stream, replacements: 0 };
    }
    const raw = core.UTF8ToString(outPtr);
    return JSON.parse(raw) as ContentStreamRedactionResult;
  } finally {
    if (outPtr) {
      core._vellum_rs_free_string(outPtr);
    }
    core._free(streamPtr);
    core._free(targetPtr);
  }
}
