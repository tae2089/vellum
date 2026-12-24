import type { PdfSignatureReport } from "../types.js";
import type { VellumCoreModule } from "./pdfium-types.js";

const textEncoder = new TextEncoder();

const EMPTY_REPORT: PdfSignatureReport = {
  hasSignatures: false,
  allValidStructure: false,
  signatures: [],
};

export interface ContentStreamRedactionResult {
  stream: string;
  replacements: number;
}

function allocUtf8(core: VellumCoreModule, value: string): number {
  const bytes = textEncoder.encode(value);
  const ptr = core._malloc(bytes.byteLength + 1);
  core.HEAPU8.set(bytes, ptr);
  core.HEAPU8[ptr + bytes.byteLength] = 0;
  return ptr;
}

export function verifyPdfSignaturesViaRust(
  core: VellumCoreModule,
  pdfBytes: Uint8Array,
): PdfSignatureReport {
  if (pdfBytes.byteLength === 0) {
    return EMPTY_REPORT;
  }
  const ptr = core._malloc(pdfBytes.byteLength);
  let outPtr = 0;
  try {
    core.HEAPU8.set(pdfBytes, ptr);
    outPtr = core._vellum_rs_verify_pdf_signatures(ptr, pdfBytes.byteLength);
    if (!outPtr) {
      return EMPTY_REPORT;
    }
    const raw = core.UTF8ToString(outPtr);
    return JSON.parse(raw) as PdfSignatureReport;
  } finally {
    if (outPtr) {
      core._vellum_rs_free_string(outPtr);
    }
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
  const streamPtr = allocUtf8(core, stream);
  const targetPtr = allocUtf8(core, target);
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
