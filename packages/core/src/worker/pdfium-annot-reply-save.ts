import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { detectPdfEncryptionState, isPdfEncryptedOrUnknown } from "../pdf-object-parser.js";
import type { SaveDocumentOptions } from "../types.js";
import { resolveScrubReEncryptOptions } from "./pdf-worker-save.js";
import { linkReplyAnnotationsDetailed } from "./pdfium-annot-metadata.js";
import { FPDF_REMOVE_SECURITY, savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Links `/IRT` reply annotations in saved PDF bytes, decrypting and re-encrypting
 * password-protected documents while preserving original encryption settings (#1561).
 * Throws `VellumError` whenever reply relationships or encryption cannot be preserved.
 */
export function finalizeSavedReplyLinks(
  pdfium: PdfiumModule,
  tempDoc: number,
  savedBytes: Uint8Array,
  annotations: Annotation[],
  options: SaveDocumentOptions,
  password?: string,
): ArrayBuffer {
  const encState = detectPdfEncryptionState(savedBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot preserve annotation reply links (/IRT): PDF encryption status could not be determined.",
    );
  }
  if (encState === "unencrypted") {
    return toArrayBuffer(linkReplyAnnotationsDetailed(savedBytes, annotations).bytes);
  }
  const reEncryptOpts = options.removeSecurity
    ? null
    : resolveScrubReEncryptOptions(savedBytes, password, options);
  const plainBytes = new Uint8Array(savePdfDocument(pdfium, tempDoc, FPDF_REMOVE_SECURITY));
  if (isPdfEncryptedOrUnknown(plainBytes)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Could not decrypt PDF to preserve annotation reply links (/IRT).",
    );
  }
  const linked = linkReplyAnnotationsDetailed(plainBytes, annotations, {
    rewriteSingleObjects: Boolean(reEncryptOpts),
  });
  if (linked.unlinkedReplyIds.length > 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Failed to preserve reply links (/IRT) for annotation(s): ${linked.unlinkedReplyIds.join(", ")}.`,
      { details: { unlinkedReplyIds: linked.unlinkedReplyIds.join(",") } },
    );
  }
  if (!reEncryptOpts) return toArrayBuffer(linked.bytes);
  try {
    return toArrayBuffer(encryptPdfBytes(linked.bytes, reEncryptOpts).bytes);
  } catch (cause) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Could not preserve encryption while saving annotation reply links (/IRT).",
      { cause },
    );
  }
}
