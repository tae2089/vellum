import type { PdfComplianceReport } from "../compliance.js";
import { unavailableChecks } from "../compliance-coverage.js";
import { checkCodes } from "../compliance-summary.js";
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

interface CachedWasmBytes {
  ptr: number;
  byteLength: number;
  fingerprint: string;
}

const cachedBytesByCore = new WeakMap<VellumCoreModule, CachedWasmBytes>();
const cacheEnabledCores = new WeakSet<VellumCoreModule>();

/** Enables document-lifetime WASM buffer reuse for a runtime session (#449). */
export function enableSecurityBytesCache(core: VellumCoreModule | null): void {
  if (core) cacheEnabledCores.add(core);
}

function computeBytesFingerprint(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  const sample = (offset: number): number => {
    let h = 0x811c9dc5;
    const end = Math.min(len, offset + 24);
    for (let i = offset; i < end; i++) {
      h ^= bytes[i] ?? 0;
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  };
  return `${len}:${sample(0)}:${sample(len >> 1)}:${sample(Math.max(0, len - 24))}`;
}

function acquirePdfBytesPtr(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
  label: string,
): { ptr: number; release: () => void } {
  if (!cacheEnabledCores.has(core)) {
    const ptr = checkedMalloc(core, pdfBytes.byteLength, label);
    core.HEAPU8.set(pdfBytes, ptr);
    return { ptr, release: () => core._free(ptr) };
  }
  const fingerprint = computeBytesFingerprint(pdfBytes);
  const cached = cachedBytesByCore.get(core);
  if (cached && cached.byteLength === pdfBytes.byteLength && cached.fingerprint === fingerprint) {
    return { ptr: cached.ptr, release: () => undefined };
  }
  if (cached) {
    core._free(cached.ptr);
    cachedBytesByCore.delete(core);
  }
  const ptr = checkedMalloc(core, pdfBytes.byteLength, label);
  core.HEAPU8.set(pdfBytes, ptr);
  cachedBytesByCore.set(core, { ptr, byteLength: pdfBytes.byteLength, fingerprint });
  return { ptr, release: () => undefined };
}

/** Releases the cached WASM heap copy held for consecutive security/compliance calls (#449). */
export function releaseCachedSecurityBytes(core: VellumCoreModule | null): void {
  if (!core) return;
  cacheEnabledCores.delete(core);
  const cached = cachedBytesByCore.get(core);
  if (!cached) return;
  core._free(cached.ptr);
  cachedBytesByCore.delete(core);
}

export function verifyPdfSignaturesViaRust(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
  options?: SignatureVerifyOptions,
): PdfSignatureReport {
  if (pdfBytes.byteLength === 0) {
    return EMPTY_REPORT;
  }
  const { ptr, release } = acquirePdfBytesPtr(core, pdfBytes, "signature verification PDF bytes");
  let fpsPtr = 0;
  let nowPtr = 0;
  let outPtr = 0;
  try {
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
    release();
  }
}

const EMPTY_COMPLIANCE_REPORT: PdfComplianceReport = {
  unavailableChecks: checkCodes,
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
  const { ptr, release } = acquirePdfBytesPtr(core, pdfBytes, "compliance check PDF bytes");
  let outPtr = 0;
  try {
    outPtr = core._vellum_rs_validate_pdf_compliance(ptr, pdfBytes.byteLength);
    if (!outPtr) {
      return EMPTY_COMPLIANCE_REPORT;
    }
    const raw = core.UTF8ToString(outPtr);
    const report = JSON.parse(raw) as PdfComplianceReport;
    const unavailable = unavailableChecks(pdfBytes);
    if (unavailable.length) {
      report.unavailableChecks = [
        ...new Set([...(report.unavailableChecks ?? []), ...unavailable]),
      ];
    }
    return report;
  } finally {
    if (outPtr) {
      core._vellum_rs_free_string(outPtr);
    }
    release();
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
  const { ptr, release } = acquirePdfBytesPtr(core, pdfBytes, "PDF GC analysis bytes");
  let outPtr = 0;
  try {
    outPtr = core._vellum_rs_analyze_pdf_gc(ptr, pdfBytes.byteLength);
    if (!outPtr) return null;
    return JSON.parse(core.UTF8ToString(outPtr)) as PdfGcReport;
  } finally {
    if (outPtr) core._vellum_rs_free_string(outPtr);
    release();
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
