import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { detectPdfEncryptionState, isPdfEncryptedOrUnknown } from "../pdf-object-parser.js";
import type { SaveDocumentOptions } from "../types.js";
import { resolveScrubReEncryptOptions } from "./pdf-worker-save.js";
import { linkReplyAnnotationsDetailed } from "./pdfium-annot-metadata.js";
import { type PendingShapes, writePendingShapes } from "./pdfium-annot-shape-save.js";
import { FPDF_REMOVE_SECURITY, savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Writes what PDFium's API cannot: the entries of line and polygon shapes (#4623) and the `/IRT`
 * links of replies. The links need decrypted names, so password-protected documents that have
 * replies are decrypted for it and encrypted again with their original settings (#1561). Throws `VellumError` whenever any of it cannot be preserved.
 */
export function finalizeSavedAnnotations(
  pdfium: PdfiumModule,
  tempDoc: number,
  savedBytes: Uint8Array,
  annotations: Annotation[],
  shapes: PendingShapes,
  options: SaveDocumentOptions,
  password?: string,
): ArrayBuffer {
  const encState = detectPdfEncryptionState(savedBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot write shapes and reply links (/IRT): PDF encryption status could not be determined.",
    );
  }
  if (encState === "unencrypted") {
    return toArrayBuffer(
      linkReplyAnnotationsDetailed(writePendingShapes(savedBytes, shapes), annotations).bytes,
    );
  }
  if (options.flatten || !annotations.some((a) => a.inReplyTo)) {
    return toArrayBuffer(writePendingShapes(savedBytes, shapes));
  }
  // The caller applies new passwords itself, and could not open these bytes with the old one.
  const reEncryptOpts =
    options.removeSecurity || options.encryption
      ? null
      : resolveScrubReEncryptOptions(savedBytes, password, options);
  const plainBytes = new Uint8Array(savePdfDocument(pdfium, tempDoc, FPDF_REMOVE_SECURITY));
  if (isPdfEncryptedOrUnknown(plainBytes)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Could not decrypt PDF to write shapes and reply links (/IRT).",
    );
  }
  const linked = linkReplyAnnotationsDetailed(writePendingShapes(plainBytes, shapes), annotations, {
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
      "Could not preserve encryption while saving shapes and reply links (/IRT).",
      { cause },
    );
  }
}
