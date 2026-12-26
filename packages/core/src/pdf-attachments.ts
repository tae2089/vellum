import {
  type PdfAttachment,
  type PdfAttachmentMeta,
  readPdfAttachmentList,
  readPdfAttachments,
} from "./pdf-attachment-reader.js";
import { PdfToolObjects } from "./pdf-tool-objects.js";

export {
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENTS_BYTES,
  type PdfAttachment,
  type PdfAttachmentMeta,
} from "./pdf-attachment-reader.js";

/**
 * Extracts linked attachments from the active PDF catalog using the latest object definitions
 * across incremental updates (#498), decodes `/Filter` arrays (#499), and enforces
 * per-file and total decompression size limits (#989).
 */
export async function extractPdfAttachments(
  bytes: Uint8Array,
  options?: { maxAttachmentBytes?: number; maxTotalBytes?: number },
): Promise<PdfAttachment[]> {
  return readPdfAttachments(new PdfToolObjects(bytes), options);
}

/** Lists linked PDF attachments without decompressing stream payloads (#989). */
export function listPdfAttachments(bytes: Uint8Array): PdfAttachmentMeta[] {
  return readPdfAttachmentList(new PdfToolObjects(bytes));
}

export function formatAttachmentSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}
