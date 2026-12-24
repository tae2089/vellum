import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { hasTrailerEncryptEntry } from "../pdf-object-parser.js";
import type { OutlineItem, SaveDocumentOptions } from "../types.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import { collectOutline } from "./pdfium-outline.js";
import { savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";

function decryptToPlainBytes(
  pdfium: PdfiumModule,
  docHandle: number,
  encryptedBytes: Uint8Array,
  existingPassword?: string,
): Uint8Array {
  const cleanDoc = pdfium._FPDF_CreateNewDocument();
  if (!cleanDoc) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Failed to create unencrypted copy for password change.",
    );
  }
  let srcDoc = docHandle;
  let tempSrcBuf = 0;
  let passPtr = 0;
  try {
    tempSrcBuf = checkedMalloc(pdfium, encryptedBytes.byteLength, "enc src pdf");
    pdfium.HEAPU8.set(encryptedBytes, tempSrcBuf);
    if (existingPassword) {
      passPtr = allocUtf8Checked(pdfium, existingPassword, "enc src password");
    }
    const reopened = pdfium._FPDF_LoadMemDocument(tempSrcBuf, encryptedBytes.byteLength, passPtr);
    if (reopened) srcDoc = reopened;
    const firstBookmark = pdfium._FPDFBookmark_GetFirstChild(srcDoc, 0);
    const outlines: OutlineItem[] = firstBookmark
      ? collectOutline(pdfium, srcDoc, firstBookmark)
      : [];
    if (!pdfium._FPDF_ImportPages(cleanDoc, srcDoc, 0, 0)) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to import decrypted pages for re-encryption.",
      );
    }
    const saved = new Uint8Array(savePdfDocument(pdfium, cleanDoc));
    return outlines.length > 0 ? injectOutlinesIntoPdf(saved, outlines) : saved;
  } finally {
    if (srcDoc !== docHandle) pdfium._FPDF_CloseDocument(srcDoc);
    if (passPtr) pdfium._free(passPtr);
    if (tempSrcBuf) pdfium._free(tempSrcBuf);
    pdfium._FPDF_CloseDocument(cleanDoc);
  }
}

/**
 * Re-encrypts PDF bytes with a new password while preserving annotations and
 * outlines from `rawPdfBytes`. When `rawPdfBytes` is still encrypted, reloads it
 * with `existingPassword` before importing into a clean document (#312).
 */
export function exportWithOptionalEncryption(
  pdfium: PdfiumModule,
  docHandle: number,
  rawPdfBytes: ArrayBuffer,
  options?: SaveDocumentOptions,
  existingPassword?: string,
): ArrayBuffer {
  if (!options?.encryption) return rawPdfBytes;
  const rawBytes = new Uint8Array(rawPdfBytes);
  const rawLatin1 = new TextDecoder("latin1").decode(rawBytes);
  const plainBytes = hasTrailerEncryptEntry(rawLatin1)
    ? decryptToPlainBytes(pdfium, docHandle, rawBytes, existingPassword)
    : rawBytes;
  return encryptPdfBytes(plainBytes, options.encryption).bytes.buffer as ArrayBuffer;
}
