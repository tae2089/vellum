import { VellumError } from "../errors.js";
import { encryptPdfBytes } from "../pdf-encryption.js";
import { inspectPdfEncryption, isOpenedWithOwnerPassword } from "../pdf-encryption-inspect.js";
import { detectPdfEncryptionState, hasPdfByteToken } from "../pdf-object-parser.js";
import { pdfHasSignatureByteRange } from "../pdf-trailer-resolve.js";
import type { OutlineItem, SaveDocumentOptions } from "../types.js";
import { pruneOrphanAcroFormFields } from "./pdf-form-prune.js";
import { injectOutlinesIntoPdf } from "./pdf-outline-inject.js";
import { collectOutline } from "./pdfium-outline.js";
import { FPDF_REMOVE_SECURITY, savePdfDocument } from "./pdfium-page-ops.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { allocUtf8Checked, checkedMalloc } from "./wasm-memory.js";
import {
  assertRedactionSecuritySaveDecision,
  hadRuntimeOriginalSignatures,
} from "./worker-redaction-security.js";

const LOSSY_METADATA_KEYS = ["/OCProperties", "/EmbeddedFiles", "/AcroForm", "/PageLabels"];

function hasLossyCatalogMetadata(pdfBytes: Uint8Array): string[] {
  return LOSSY_METADATA_KEYS.filter((key) => hasPdfByteToken(pdfBytes, key));
}

export function decryptToPlainBytes(
  pdfium: PdfiumModule,
  docHandle: number,
  encryptedBytes: Uint8Array,
  existingPassword?: string,
): Uint8Array {
  let srcDoc = docHandle;
  let tempSrcBuf = 0;
  let passPtr = 0;
  let cleanDoc = 0;
  try {
    tempSrcBuf = checkedMalloc(pdfium, encryptedBytes.byteLength, "enc src pdf");
    pdfium.HEAPU8.set(encryptedBytes, tempSrcBuf);
    if (existingPassword) {
      passPtr = allocUtf8Checked(pdfium, existingPassword, "enc src password");
    }
    const reopened = pdfium._FPDF_LoadMemDocument(tempSrcBuf, encryptedBytes.byteLength, passPtr);
    if (reopened) srcDoc = reopened;

    // Prefer FPDF_REMOVE_SECURITY directly so /OCProperties, /EmbeddedFiles, /AcroForm,
    // /PageLabels, and /Outlines stay intact across password changes (#605).
    const directSaved = new Uint8Array(savePdfDocument(pdfium, srcDoc, FPDF_REMOVE_SECURITY));
    if (detectPdfEncryptionState(directSaved) === "unencrypted") {
      return directSaved;
    }

    const wouldDrop = hasLossyCatalogMetadata(directSaved);
    if (wouldDrop.length > 0) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot re-encrypt document without losing catalog metadata: ${wouldDrop.join(", ")}.`,
        { details: { missingMetadata: wouldDrop.join(",") } },
      );
    }

    cleanDoc = pdfium._FPDF_CreateNewDocument();
    if (!cleanDoc) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        "Failed to create unencrypted copy for password change.",
      );
    }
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
    if (cleanDoc) pdfium._FPDF_CloseDocument(cleanDoc);
  }
}

export function resolveScrubReEncryptOptions(
  rawBytes: Uint8Array,
  pwd: string | undefined,
  options: SaveDocumentOptions | undefined,
): NonNullable<SaveDocumentOptions["encryption"]> {
  if (options?.encryption) return options.encryption;
  const origEnc = inspectPdfEncryption(rawBytes);
  if (!pwd || isOpenedWithOwnerPassword(rawBytes, pwd)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot preserve existing user/owner passwords automatically when opened with the owner password. Pass options.encryption with explicit passwords, or options.removeSecurity: true to save unencrypted.",
      {
        details: {
          requiresOwnerPasswordDecision: "true",
          algorithm: origEnc?.algorithm ?? "rc4-128",
          permissionFlags: String(origEnc?.permissionFlags ?? -4),
          hasRestrictions: String(origEnc?.hasRestrictions ?? false),
        },
      },
    );
  }
  return {
    userPassword: pwd,
    algorithm: origEnc?.algorithm ?? "rc4-128",
    permissions: origEnc?.permissions,
    rawPermissionFlags: origEnc?.permissionFlags,
  };
}

function finalizeSaveBytes(
  pdfium: PdfiumModule,
  docHandle: number,
  plainBytes: Uint8Array,
  options: SaveDocumentOptions | undefined,
  optimizeFn: (bytes: Uint8Array, opt: NonNullable<SaveDocumentOptions["optimize"]>) => Uint8Array,
  pwd: string | undefined,
): ArrayBuffer {
  const maybeOpt = options?.optimize ? optimizeFn(plainBytes, options.optimize) : plainBytes;
  return exportWithOptionalEncryption(
    pdfium,
    docHandle,
    maybeOpt.buffer.slice(
      maybeOpt.byteOffset,
      maybeOpt.byteOffset + maybeOpt.byteLength,
    ) as ArrayBuffer,
    options,
    pwd,
  );
}

/** Rejects contradictory save option combinations explicitly rather than ignoring them (#1338). */
export function validateSaveOptionCompatibility(options?: SaveDocumentOptions): void {
  if (options?.removeSecurity === true && options.encryption !== undefined) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Incompatible save options: cannot combine removeSecurity with encryption.",
    );
  }
}

/** Executes full save pipeline (passthrough for unsigned-clean signed PDFs, scrub, optimize, encrypt) (#531, #593, #605, #1338). */
export function runWorkerSaveDocument(
  runtime: {
    requireDoc: () => {
      pdfium: PdfiumModule;
      docHandle: number;
      pages: import("../types.js").PageInfo[];
    };
    readDocBytes: () => Uint8Array;
    isDirty: () => boolean;
    getPassword: () => string | undefined;
    assertNotCorrupted?: (operation: string) => void;
  },
  options: SaveDocumentOptions | undefined,
  bakeFn: () => ArrayBuffer,
  scrubFn: (bytes: Uint8Array) => Uint8Array,
  optimizeFn: (bytes: Uint8Array, opt: NonNullable<SaveDocumentOptions["optimize"]>) => Uint8Array,
): ArrayBuffer {
  runtime.assertNotCorrupted?.("save document");
  validateSaveOptionCompatibility(options);
  const { pdfium, docHandle } = runtime.requireDoc();
  if (
    hadRuntimeOriginalSignatures(
      runtime as unknown as import("./pdfium-runtime.js").PdfiumRuntime,
    ) &&
    !options?.allowBreakingSignatures &&
    !options?.workspaceBaseline
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Document has existing digital signatures; saving modifications will invalidate them. Pass allowBreakingSignatures: true to proceed.",
      { details: { requiresAllowBreakingSignatures: "true" } },
    );
  }
  assertRedactionSecuritySaveDecision(
    runtime as unknown as import("./pdfium-runtime.js").PdfiumRuntime,
    options,
  );
  const passthrough = resolveSignedPdfSaveBytes(runtime.readDocBytes(), runtime.isDirty(), options);
  if (passthrough) return passthrough;
  const rawBytes = new Uint8Array(bakeFn());
  const pwd = runtime.getPassword();
  const encState = detectPdfEncryptionState(rawBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot save document: PDF encryption status could not be determined.",
    );
  }
  const isEncrypted = encState === "encrypted";
  if (options?.removeSecurity && isEncrypted) {
    const decrypted = decryptToPlainBytes(pdfium, docHandle, rawBytes, pwd);
    const scrubbed = scrubFn(decrypted);
    const maybeOpt = options.optimize ? optimizeFn(scrubbed, options.optimize) : scrubbed;
    return maybeOpt.buffer.slice(
      maybeOpt.byteOffset,
      maybeOpt.byteOffset + maybeOpt.byteLength,
    ) as ArrayBuffer;
  }
  if (isEncrypted) {
    // Decrypt before scrubbing redacted AcroForm fields so encrypted saves never fail (#540),
    // and preserve original algorithm + permission flags (#656).
    try {
      return finalizeSaveBytes(pdfium, docHandle, scrubFn(rawBytes), options, optimizeFn, pwd);
    } catch (error) {
      if (
        error instanceof VellumError &&
        (error.code === "PDF_OBJECT_NUMBER_OUT_OF_RANGE" ||
          error.code === "PDF_STRUCTURE_LIMIT_EXCEEDED")
      ) {
        throw error;
      }
      const reEncryptOpts = resolveScrubReEncryptOptions(rawBytes, pwd, options);
      const plainBytes = scrubFn(decryptToPlainBytes(pdfium, docHandle, rawBytes, pwd));
      return finalizeSaveBytes(
        pdfium,
        docHandle,
        plainBytes,
        { ...options, encryption: reEncryptOpts },
        optimizeFn,
        pwd,
      );
    }
  }
  return finalizeSaveBytes(pdfium, docHandle, scrubFn(rawBytes), options, optimizeFn, pwd);
}

/**
 * Preserves exact original bytes when saving an unmodified signed PDF (#593), and
 * refuses to silently rewrite/invalidate signatures when the document is dirty.
 */
export function resolveSignedPdfSaveBytes(
  originalBytes: Uint8Array,
  dirty: boolean,
  options?: SaveDocumentOptions,
): ArrayBuffer | null {
  const hasSignatures = pdfHasSignatureByteRange(originalBytes);
  if (!hasSignatures) return null;
  const wantsTransform = Boolean(
    options?.includeAnnotations ||
      options?.flatten ||
      options?.optimize ||
      options?.encryption ||
      options?.removeSecurity,
  );
  if (!dirty && !wantsTransform) {
    const copy = new Uint8Array(originalBytes.byteLength);
    copy.set(originalBytes);
    return copy.buffer;
  }
  if ((dirty || wantsTransform) && !options?.allowBreakingSignatures) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Document has existing digital signatures; saving modifications will invalidate them. Pass allowBreakingSignatures: true to proceed.",
      { details: { requiresAllowBreakingSignatures: "true" } },
    );
  }
  return null;
}

/**
 * Re-encrypts PDF bytes with a new password while preserving layers, attachments,
 * forms, page labels, annotations, and outlines (#312, #605).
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
  const encState = detectPdfEncryptionState(rawBytes);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot export PDF: PDF encryption status could not be determined.",
    );
  }
  const plainBytes =
    encState === "encrypted"
      ? decryptToPlainBytes(pdfium, docHandle, rawBytes, existingPassword)
      : rawBytes;
  return encryptPdfBytes(plainBytes, options.encryption).bytes.buffer as ArrayBuffer;
}

/** Decrypts, injects AcroForm/outlines, and re-encrypts an encrypted merge preserving original permissions (#651). */
export function finalizeEncryptedMergeBytes(
  pdfium: PdfiumModule,
  docHandle: number,
  saved: Uint8Array,
  originalBytes: Uint8Array,
  pwd: string | undefined,
  combinedOutlines: import("../types.js").OutlineItem[],
  ensureAcroForm: (b: Uint8Array) => Uint8Array,
): Uint8Array {
  const origEnc = inspectPdfEncryption(originalBytes);
  if (!pwd || isOpenedWithOwnerPassword(originalBytes, pwd)) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot merge outline/metadata into an owner-password-opened encrypted PDF without losing the existing user password.",
    );
  }
  const plainSaved = decryptToPlainBytes(pdfium, docHandle, saved, pwd);
  let plainMerged = ensureAcroForm(plainSaved);
  if (combinedOutlines.length > 0) {
    plainMerged = injectOutlinesIntoPdf(plainMerged, combinedOutlines);
  }
  return encryptPdfBytes(plainMerged, {
    userPassword: pwd,
    algorithm: origEnc?.algorithm ?? "rc4-128",
    permissions: origEnc?.permissions,
    rawPermissionFlags: origEnc?.permissionFlags,
  }).bytes;
}

/**
 * Prunes orphaned AcroForm fields after deleting a page, decrypting and re-encrypting
 * with original algorithm and permissions when the PDF is password-protected (#659, #721).
 */
export function pruneDeletedPageForms(
  pdfium: PdfiumModule,
  docHandle: number,
  saved: Uint8Array,
  pwd: string | undefined,
): Uint8Array | null {
  const encState = detectPdfEncryptionState(saved);
  if (encState === "unknown") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot prune form fields: PDF encryption status could not be determined.",
    );
  }
  if (encState === "unencrypted") {
    const pruned = pruneOrphanAcroFormFields(saved);
    return pruned !== saved ? pruned : null;
  }
  const plain = decryptToPlainBytes(pdfium, docHandle, saved, pwd);
  const prunedPlain = pruneOrphanAcroFormFields(plain);
  if (prunedPlain === plain) return null;
  const reEncryptOpts = resolveScrubReEncryptOptions(saved, pwd, undefined);
  return encryptPdfBytes(prunedPlain, reEncryptOpts).bytes;
}
