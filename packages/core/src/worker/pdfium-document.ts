import { VellumError } from "../errors.js";
import { getDocumentPermissionSummary } from "../pdf-encryption-inspect.js";
import { detectPdfEncryptionState } from "../pdf-object-parser.js";
import type { DocumentInfo, PageInfo } from "../types.js";
import { clearImportedPdfAnnotations, importPdfAnnotationsIntoStore } from "./pdfium-annot-sync.js";
import { collectOutline } from "./pdfium-outline.js";
import { readPdfPagesInfo } from "./pdfium-runtime-pages.js";
import { pdfFontWarnings } from "./pdfium-system-fonts.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { createSearchIndex } from "./search-index-bridge.js";

export const PDFIUM_BUILD_TAG = "chromium/8230";

export function readEngineVersion(core: VellumCoreModule): string {
  const ptr = core._vellum_rs_version();
  if (!ptr) return "unknown";
  try {
    return `${core.UTF8ToString(ptr)}+pdfium-wasm(${PDFIUM_BUILD_TAG})`;
  } finally {
    core._vellum_rs_free_string(ptr);
  }
}

export interface PdfDocumentHandle {
  docHandle: number;
  dataPtr: number;
}

export type PermissionInfo = Pick<
  DocumentInfo,
  | "permissions"
  | "openedWithOwnerPassword"
  | "permissionAccessLevel"
  | "encryption"
  | "canPreserveEncryption"
>;

export function readPermissionInfo(
  bytes: Uint8Array,
  password?: string,
): PermissionInfo | undefined {
  // Skip full inspection only when encryption state is definitively unencrypted.
  if (detectPdfEncryptionState(bytes) === "unencrypted") return;
  try {
    const summary = getDocumentPermissionSummary(bytes, password);
    if (!summary) return;
    return {
      permissions: summary.permissions,
      openedWithOwnerPassword: summary.openedWithOwnerPassword,
      permissionAccessLevel: summary.accessLevel,
      ...(summary.algorithm !== undefined
        ? {
            encryption: {
              algorithm: summary.algorithm,
              permissionFlags: summary.permissionFlags,
              permissions: summary.permissions,
              hasRestrictions: summary.hasRestrictions,
            },
            canPreserveEncryption: summary.canPreserveEncryption ?? false,
          }
        : {}),
    };
  } catch {
    // Advisory metadata may be unavailable even when PDFium can open the document.
    return;
  }
}

/**
 * Recomputes permission metadata across in-memory reloads without re-inspecting on
 * same-password edits. When redaction clears the password (`nextPassword === null`),
 * advisory UI restrictions stay active while `encryption`/`canPreserveEncryption` clear (#4040).
 */
export function resolveReloadPermissionInfo(
  bytes: Uint8Array,
  effectivePassword: string | undefined,
  prev: PermissionInfo | undefined,
  nextPassword?: string | null,
): PermissionInfo | undefined {
  if (nextPassword === null) {
    return prev
      ? {
          permissions: prev.permissions,
          openedWithOwnerPassword: prev.openedWithOwnerPassword,
          permissionAccessLevel: prev.permissionAccessLevel,
        }
      : undefined;
  }
  if (nextPassword === undefined && prev !== undefined) return prev;
  return readPermissionInfo(bytes, effectivePassword);
}

export function readPdfDocumentInfo(
  pdfium: PdfiumModule,
  docHandle: number,
  pages: PageInfo[],
  title: string,
  permissions?: PermissionInfo,
): DocumentInfo {
  const firstBookmark = pdfium._FPDFBookmark_GetFirstChild(docHandle, 0);
  const outline = firstBookmark ? collectOutline(pdfium, docHandle, firstBookmark) : [];
  const warnings = pdfFontWarnings(pdfium);
  return {
    title,
    ...(warnings.length && { warnings }),
    mimeType: "application/pdf",
    pageCount: pages.length,
    pages,
    outline,
    ...permissions,
  };
}

/** Only new documents need a store and index. A reload retains the current ones. */
export function preparePdfDocument(
  pdfium: PdfiumModule,
  { docHandle, dataPtr }: PdfDocumentHandle,
  title: string,
  permissions: PermissionInfo | undefined,
  newStoreCore?: VellumCoreModule,
  bytes?: Uint8Array,
) {
  let storeHandle = 0;
  try {
    if (!docHandle) throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    const pages = readPdfPagesInfo(pdfium, docHandle);
    const info = readPdfDocumentInfo(pdfium, docHandle, pages, title, permissions);
    if (newStoreCore) {
      storeHandle = newStoreCore._vellum_rs_store_create();
      if (!storeHandle) {
        throw new VellumError("DOCUMENT_OPEN_FAILED", "Could not create PDF annotation store.");
      }
      importPdfAnnotationsIntoStore(pdfium, docHandle, pages, newStoreCore, storeHandle, bytes);
    }
    const searchIndexHandle = newStoreCore ? createSearchIndex(newStoreCore) : 0;
    return { info, storeHandle, searchIndexHandle };
  } catch (error) {
    // Close the candidate before releasing its backing bytes. For an external
    // handle the controller releases the availability callbacks after this throws.
    try {
      if (storeHandle) {
        clearImportedPdfAnnotations(storeHandle);
        newStoreCore?._vellum_rs_store_destroy(storeHandle);
      }
    } finally {
      try {
        if (docHandle) pdfium._FPDF_CloseDocument(docHandle);
      } finally {
        if (dataPtr) pdfium._free(dataPtr);
      }
    }
    throw error;
  }
}
