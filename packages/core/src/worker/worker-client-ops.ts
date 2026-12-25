import type { RedactionRegion, RedactionResult } from "../annotation-types.js";
import type { PdfComplianceReport } from "../compliance.js";
import { VellumError } from "../errors.js";
import type { PdfAConvertOptions } from "../pdfa-converter.js";
import type {
  PdfOptimizeOptions,
  PdfOptimizeResult,
  PdfSignatureReport,
  SignatureVerifyOptions,
} from "../types.js";
import type { WorkerRequest, WorkerSuccessResponse } from "./protocol.js";

export type WorkerSendFn = (
  payload: WorkerRequest extends infer R
    ? R extends { id: number }
      ? Omit<R, "id">
      : never
    : never,
) => Promise<WorkerSuccessResponse>;

export interface WorkerPdfAConvertResult {
  bytes: Uint8Array;
  part: "2";
  conformance: "B";
  language: string;
  strippedEncrypt: boolean;
  strippedActionsCount: number;
  report: PdfComplianceReport;
}

export async function sendExtractPages(send: WorkerSendFn, pageIndices: number[]) {
  const res = await send({ type: "extractPages", pageIndices });
  if (res.type !== "extractPages") {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for extractPages.");
  }
  return new Uint8Array(res.pdfBytes);
}

export async function sendApplyRedactions(
  send: WorkerSendFn,
  regions: RedactionRegion[],
): Promise<RedactionResult> {
  const res = await send({ type: "applyRedactions", regions });
  if (res.type !== "applyRedactions") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Unexpected worker response for applyRedactions.",
    );
  }
  return res.result;
}

export async function sendVerifySignatures(
  send: WorkerSendFn,
  options?: SignatureVerifyOptions,
): Promise<PdfSignatureReport> {
  const res = await send({ type: "verifySignatures", options });
  if (res.type !== "verifySignatures") {
    throw new VellumError("UNKNOWN", "Unexpected worker response for verifySignatures.");
  }
  return res.report;
}

export async function sendValidateCompliance(send: WorkerSendFn): Promise<PdfComplianceReport> {
  const res = await send({ type: "validateCompliance" });
  if (res.type !== "validateCompliance") {
    throw new VellumError("UNKNOWN", "Unexpected worker response for validateCompliance.");
  }
  return res.report;
}

export async function sendOptimizeDocument(
  send: WorkerSendFn,
  options?: PdfOptimizeOptions,
): Promise<PdfOptimizeResult> {
  const res = await send({ type: "optimizeDocument", options });
  if (res.type !== "optimizeDocument") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Unexpected worker response for optimizeDocument.",
    );
  }
  return {
    bytes: new Uint8Array(res.pdfBytes),
    originalSize: res.originalSize,
    optimizedSize: res.optimizedSize,
    removedObjectCount: res.removedObjectCount,
    deduplicatedStreamCount: res.deduplicatedStreamCount,
    linearized: res.linearized,
  };
}

export async function sendConvertToPdfA2b(
  send: WorkerSendFn,
  options?: PdfAConvertOptions,
): Promise<WorkerPdfAConvertResult> {
  const res = await send({ type: "convertToPdfA2b", options });
  if (res.type !== "convertToPdfA2b") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Unexpected worker response for convertToPdfA2b.",
    );
  }
  return {
    bytes: new Uint8Array(res.pdfBytes),
    part: res.part,
    conformance: res.conformance,
    language: res.language,
    strippedEncrypt: res.strippedEncrypt,
    strippedActionsCount: res.strippedActionsCount,
    report: res.report,
  };
}
