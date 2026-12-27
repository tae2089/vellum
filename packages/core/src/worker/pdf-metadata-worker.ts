import { VellumError, type VellumErrorCode } from "../errors.js";
import {
  openAttachmentReader,
  type PdfAttachment,
  type PdfAttachmentMeta,
} from "../pdf-attachment-reader.js";
import { readLayerMetadata } from "../pdf-layer-reader.js";
import type { PdfLayer } from "../pdf-layers.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import { PdfToolObjects } from "../pdf-tool-objects.js";
import { readPdfToolsMetadata } from "../pdf-tools-metadata.js";
import { acceptScriptPolicy } from "./script-approval.js";

interface AttachmentList {
  pdfLayers: PdfLayer[];
  pdfLayerLimitExceeded?: boolean;
  pdfAttachments: PdfAttachmentMeta[];
  limitExceeded?: boolean;
}

type Request =
  | ArrayBuffer
  | Blob
  | { type: "list"; source: ArrayBuffer | Blob }
  | { type: "read-attachment"; id: string; requestId: number };

export type MetadataReply =
  | { kind: "encrypted" }
  | { kind: "ok"; value: Awaited<ReturnType<typeof readPdfToolsMetadata>> }
  | { kind: "listed"; value: AttachmentList }
  | { kind: "attachment"; value: PdfAttachment; requestId: number }
  | { kind: "error"; code: VellumErrorCode; details?: Record<string, string | number> };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<Request>) => void;
  postMessage: (reply: MetadataReply, transfer?: Transferable[]) => void;
};

// A worker belongs to one document. Only an on-demand list with attachments
// retains a reader across messages. Termination releases all cached bytes.
let reader: ReturnType<typeof openAttachmentReader> | undefined;

function list(bytes: Uint8Array): AttachmentList {
  const input = new PdfToolObjects(bytes);
  const layers = readLayerMetadata(input);
  try {
    reader = openAttachmentReader(input);
    return { ...layers, pdfAttachments: reader.list };
  } catch (error) {
    if (!(error instanceof VellumError && error.code === "PDF_ATTACHMENT_LIMIT_EXCEEDED"))
      throw error;
    return { ...layers, pdfAttachments: [], limitExceeded: true };
  }
}

scope.onmessage = async (event) => {
  try {
    if (acceptScriptPolicy(event)) return;
    const request = event.data;
    if ("requestId" in request) {
      if (!reader) throw new VellumError("PDF_METADATA_FAILED", "No active attachment reader.");
      const value = await reader.read(request.id);
      scope.postMessage({ kind: "attachment", requestId: request.requestId, value }, [
        value.data.buffer,
      ]);
      return;
    }
    const deferred = "source" in request;
    const data = deferred ? request.source : request;
    const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    const encryptionState = detectPdfEncryptionState(bytes);
    if (encryptionState === "encrypted") {
      scope.postMessage({ kind: "encrypted" });
      return;
    }
    if (encryptionState === "unknown") {
      throw new VellumError("PDF_METADATA_FAILED", "Cannot determine PDF encryption status.");
    }
    if (deferred) {
      scope.postMessage({ kind: "listed", value: list(bytes) });
      return;
    }
    const value = await readPdfToolsMetadata(bytes);
    const buffers = new Set(value.pdfAttachments.map((file) => file.data.buffer));
    scope.postMessage({ kind: "ok", value }, [...buffers]);
  } catch (error) {
    if (
      error instanceof VellumError &&
      (error.code === "PDF_STRUCTURE_LIMIT_EXCEEDED" ||
        error.code === "PDF_DATA_LIMIT_EXCEEDED" ||
        error.code === "PDF_ATTACHMENT_LIMIT_EXCEEDED")
    ) {
      scope.postMessage({ kind: "error", code: error.code, details: error.details });
    } else {
      scope.postMessage({ kind: "error", code: "PDF_METADATA_FAILED" });
    }
  }
};
