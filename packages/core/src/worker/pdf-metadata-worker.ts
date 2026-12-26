import { VellumError, type VellumErrorCode } from "../errors.js";
import { hasPdfByteToken, hasTrailerEncryptBytes } from "../pdf-object-parser.js";
import { readPdfToolsMetadata } from "../pdf-tools-metadata.js";
import { acceptScriptPolicy } from "./script-approval.js";

export type MetadataReply =
  | { kind: "encrypted" }
  | { kind: "ok"; value: Awaited<ReturnType<typeof readPdfToolsMetadata>> }
  | { kind: "error"; code: VellumErrorCode; details?: Record<string, string | number> };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<ArrayBuffer | Blob>) => void;
  postMessage: (reply: MetadataReply, transfer?: Transferable[]) => void;
};

scope.onmessage = async (event) => {
  try {
    if (acceptScriptPolicy(event)) return;
    const data = event.data;
    const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
    if (hasTrailerEncryptBytes(bytes) || hasPdfByteToken(bytes, "/Encrypt <<")) {
      scope.postMessage({ kind: "encrypted" });
      return;
    }
    const value = await readPdfToolsMetadata(bytes);
    const buffers = new Set(value.pdfAttachments.map((file) => file.data.buffer));
    scope.postMessage({ kind: "ok", value }, [...buffers]);
  } catch (error) {
    if (error instanceof VellumError && error.code === "PDF_DATA_LIMIT_EXCEEDED") {
      scope.postMessage({ kind: "error", code: error.code, details: error.details });
    } else {
      scope.postMessage({ kind: "error", code: "PDF_METADATA_FAILED" });
    }
  }
};
