import type {
  Annotation,
  AnnotationHistoryState,
  ApplyRedactionsOptions,
  RedactionRegion,
  RedactionResult,
} from "../annotation-types.js";
import type { PdfComplianceReport } from "../compliance.js";
import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import type { FormFieldDraft } from "../form-builder.js";
import type { PdfAConvertOptions } from "../pdfa-converter.js";
import { markRenderedSignatures } from "../signature-appearance.js";
import type {
  DocumentInfo,
  FormField,
  ImportXfdfOptions,
  PageLink,
  PdfOptimizeOptions,
  PdfOptimizeResult,
  PdfSignatureReport,
  SaveDocumentOptions,
  SignatureVerifyOptions,
} from "../types.js";
import type {
  PdfTextObjectInfo,
  ReplaceTextObjectOptions,
  ReplaceTextObjectResult,
} from "./pdfium-content-edit.js";
import type { WorkerRequest, WorkerSuccessResponse } from "./protocol.js";
import { prepareTransferableBytes } from "./worker-client-queue.js";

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

export async function sendExtractPages(
  send: WorkerSendFn,
  pageIndices: number[],
  onWarning?: (warning: string) => void,
  options?: Pick<import("../save-types.js").SaveDocumentOptions, "encryption" | "removeSecurity">,
) {
  const res = await send({ type: "extractPages", pageIndices, ...(options ? { options } : {}) });
  if (res.type !== "extractPages") {
    throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for extractPages.");
  }
  if (res.omittedLinks) onWarning?.(documentWarnings.omittedPageLinks);
  return new Uint8Array(res.pdfBytes);
}

export async function sendApplyRedactions(
  send: WorkerSendFn,
  regions: RedactionRegion[],
  options?: ApplyRedactionsOptions,
): Promise<RedactionResult> {
  const res = await send({ type: "applyRedactions", regions, ...(options ? { options } : {}) });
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

export async function sendAddAnnotation(send: WorkerSendFn, annotation: Annotation) {
  const res = await send({ type: "addAnnotation", annotation });
  if (res.type !== "addAnnotation") {
    throw new VellumError("ANNOTATION_FAILED", "Unexpected worker response for addAnnotation.");
  }
  return res.annotationId;
}
export async function sendRemoveAnnotation(send: WorkerSendFn, annotationId: string) {
  const res = await send({ type: "removeAnnotation", annotationId });
  return res.type === "removeAnnotation" ? res.changed : false;
}
export async function sendUpdateAnnotation(send: WorkerSendFn, annotation: Annotation) {
  const res = await send({ type: "updateAnnotation", annotation });
  return res.type === "updateAnnotation" ? res.changed : false;
}
export async function sendClearAnnotations(send: WorkerSendFn) {
  const res = await send({ type: "clearAnnotations" });
  return res.type === "clearAnnotations" ? res.changed : false;
}
export async function sendListAnnotations(
  send: WorkerSendFn,
  order?: "workspace",
): Promise<Annotation[]> {
  const res = await send({ type: "listAnnotations", ...(order && { order }) });
  if (res.type !== "listAnnotations") return [];
  markRenderedSignatures(res.annotations, res.renderedSignatureIds);
  return res.annotations;
}
export async function sendUndo(send: WorkerSendFn) {
  const res = await send({ type: "undo" });
  return res.type === "undo" ? res.changed : false;
}
export async function sendRedo(send: WorkerSendFn) {
  const res = await send({ type: "redo" });
  return res.type === "redo" ? res.changed : false;
}
export async function sendGetHistoryState(send: WorkerSendFn): Promise<AnnotationHistoryState> {
  const res = await send({ type: "getHistoryState" });
  return res.type === "getHistoryState" ? res.history : { canUndo: false, canRedo: false };
}
export async function sendExportXfdf(send: WorkerSendFn) {
  const res = await send({ type: "exportXfdf" });
  return res.type === "exportXfdf" ? res.xfdf : "";
}
export async function sendImportXfdf(
  send: WorkerSendFn,
  xfdf: string,
  options?: ImportXfdfOptions,
) {
  const res = await send({ type: "importXfdf", xfdf, mode: options?.mode });
  if (res.type !== "importXfdf") {
    throw new VellumError("XFDF_IMPORT_FAILED", "Unexpected worker response for importXfdf.");
  }
  return res.count;
}
export async function sendExportAnnotationsJson(send: WorkerSendFn) {
  const res = await send({ type: "exportAnnotationsJson" });
  return res.type === "exportAnnotationsJson" ? res.json : "[]";
}
export async function sendDeletePage(send: WorkerSendFn, pageIndex: number): Promise<DocumentInfo> {
  const res = await send({ type: "deletePage", pageIndex });
  if (res.type !== "pageOp")
    throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for deletePage.");
  return res.document;
}
export async function sendRotatePage(
  send: WorkerSendFn,
  pageIndex: number,
  deltaDegrees: 90 | 180 | 270,
): Promise<DocumentInfo> {
  const res = await send({ type: "rotatePage", pageIndex, deltaDegrees });
  if (res.type !== "pageOp")
    throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for rotatePage.");
  return res.document;
}
export async function sendMovePage(
  send: WorkerSendFn,
  fromIndex: number,
  toIndex: number,
): Promise<DocumentInfo> {
  const res = await send({ type: "movePage", fromIndex, toIndex });
  if (res.type !== "pageOp")
    throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for movePage.");
  return res.document;
}
export async function sendMergeDocument(
  send: (p: Parameters<WorkerSendFn>[0], t?: Transferable[]) => Promise<WorkerSuccessResponse>,
  bytes: Uint8Array,
  fileName?: string,
): Promise<DocumentInfo> {
  const buf = prepareTransferableBytes(bytes, false);
  const res = await send({ type: "mergeDocument", bytes: buf, fileName }, [buf]);
  if (res.type !== "pageOp")
    throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for mergeDocument.");
  return res.document;
}
export async function sendSaveDocument(
  send: WorkerSendFn,
  options?: SaveDocumentOptions,
): Promise<Uint8Array> {
  const res = await send({ type: "saveDocument", options });
  if (res.type !== "saveDocument")
    throw new VellumError("PAGE_OPERATION_FAILED", "Unexpected worker response for saveDocument.");
  return new Uint8Array(res.pdfBytes);
}
export async function sendSetFormFieldValue(
  send: WorkerSendFn,
  pageIndex: number,
  annotIndex: number,
  value: string | boolean,
): Promise<boolean> {
  const res = await send({ type: "setFormFieldValue", pageIndex, annotIndex, value });
  return res.type === "setFormFieldValue" ? res.updated : false;
}
export async function sendCreateFormField(send: WorkerSendFn, draft: FormFieldDraft) {
  const res = await send({ type: "createFormField", draft });
  return res.type === "createFormField" ? res.annotIndex : -1;
}
export async function sendGetTextObjects(
  send: WorkerSendFn,
  pageIndex: number,
): Promise<PdfTextObjectInfo[]> {
  const res = await send({ type: "getTextObjects", pageIndex });
  return res.type === "getTextObjects" ? res.objects : [];
}
export async function sendReplaceTextObject(
  send: WorkerSendFn,
  pageIndex: number,
  objectIndex: number,
  newText: string,
  options?: ReplaceTextObjectOptions,
): Promise<ReplaceTextObjectResult> {
  const res = await send({ type: "replaceTextObject", pageIndex, objectIndex, newText, options });
  return res.type === "replaceTextObject"
    ? res.result
    : { replaced: false, usedFallbackFont: false, newObjectIndex: -1 };
}
export async function sendOpenProgressive(
  send: WorkerSendFn,
  params: {
    url: string;
    blob?: Blob;
    fileName?: string;
    password?: string;
    chunkSize?: number;
    maxDocumentBytes?: number;
    maxInMemoryBytes?: number;
    headers?: Record<string, string>;
    credentials?: RequestCredentials;
  },
) {
  const res = await send({ type: "openProgressive", ...params });
  if (res.type !== "openProgressive") {
    throw new VellumError("UNKNOWN", "Unexpected worker response for openProgressive.");
  }
  return { document: res.document, stats: res.stats };
}
export async function sendGetProgressiveStats(send: WorkerSendFn) {
  const res = await send({ type: "getProgressiveStats" });
  return res.type === "getProgressiveStats" ? res.stats : null;
}
export type { FormField, PageLink };
