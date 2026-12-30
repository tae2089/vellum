import type { AssetIntegrityMap } from "../asset-integrity.js";
import { VellumError } from "../errors.js";
import type { FontIntegrity } from "../fonts/font-integrity.js";
import type {
  DocumentInfo,
  PageInfo,
  PageTextContent,
  PdfSignatureReport,
  Rotation,
  SearchOptions,
  SearchResult,
} from "../types.js";
import type { PdfWorkerGuard } from "./pdf-worker-guard.js";
import { clearImportedPdfAnnotations } from "./pdfium-annot-sync.js";
import {
  type PdfDocumentHandle,
  type PermissionInfo,
  preparePdfDocument,
  readEngineVersion,
  readPdfDocumentInfo,
  readPermissionInfo,
  resolveReloadPermissionInfo,
} from "./pdfium-document.js";
import { loadPdfiumModule, loadVellumCoreModule } from "./pdfium-loader.js";
import { loadPdfBytesHandle } from "./pdfium-page-ops.js";
import type { OverlayAnnotations } from "./pdfium-render-overlay.js";
import { readPdfPagesInfo, renderPageBitmapToRgba } from "./pdfium-runtime-pages.js";
import { readPageTextString, searchDocument } from "./pdfium-search.js";
import { installPdfFonts, withFontWarnings } from "./pdfium-system-fonts.js";
import { extractPageText } from "./pdfium-text.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import { RuntimeInit } from "./runtime-assets.js";
import {
  clearSearchIndex,
  destroySearchIndex,
  searchWithRustIndex,
  setSearchIndexPage,
} from "./search-index-bridge.js";
import {
  enableSecurityBytesCache,
  releaseCachedSecurityBytes,
  verifyPdfSignaturesViaRust,
} from "./security-bridge.js";
import { checkedMalloc } from "./wasm-memory.js";

const FORM_INFO_BYTES = 160;

export class PdfiumRuntime {
  private pdfium: PdfiumModule | null = null;
  private core: VellumCoreModule | null = null;
  private docHandle = 0;
  docBytesPtr = 0;
  docBytesLength = 0;
  private docPassword: string | undefined;
  private permissionInfo: PermissionInfo | undefined;
  private storeHandle = 0;
  private formHandle = 0;
  private formInfoPtr = 0;
  private searchIndexHandle = 0;
  private contentRevision = 0;
  private readonly indexedPages = new Set<number>();
  private readonly rotationLoaded = new Set<number>();
  private title = "PDF Document";
  private pages: PageInfo[] = [];
  private dirty = false;
  private corrupted = false;

  private readonly initialization = new RuntimeInit();
  constructor(private readonly guard?: PdfWorkerGuard) {}

  async init(
    wasmBaseUrl: string,
    integrity?: AssetIntegrityMap,
    customFontUrl?: string,
    fontIntegrity?: FontIntegrity,
    fontFetchTimeoutMs?: number,
  ): Promise<string> {
    this.guard?.assertActive();
    const base = wasmBaseUrl.replace(/\/+$/, "");
    return this.initialization.start(
      base,
      integrity,
      async () => {
        const [pdfium, core] = await Promise.all([
          loadPdfiumModule(base, integrity, undefined, this.guard),
          loadVellumCoreModule(base, integrity, this.guard),
        ]);
        await installPdfFonts(pdfium, customFontUrl, fontIntegrity, fontFetchTimeoutMs);
        this.pdfium = pdfium;
        this.core = core;
        return readEngineVersion(core);
      },
      customFontUrl,
      fontIntegrity,
    );
  }

  open(bytes: Uint8Array, fileName: string, password?: string): DocumentInfo {
    const { pdfium } = this.requireModules();
    return withFontWarnings(pdfium, () => {
      const candidate = loadPdfBytesHandle(pdfium, bytes, password, false);
      return this.activateDocument(candidate, fileName, password, bytes);
    });
  }

  openExternalDocHandle(docHandle: number, fileName: string, password?: string): DocumentInfo {
    return withFontWarnings(this.requireModules().pdfium, () =>
      this.activateDocument({ docHandle, dataPtr: 0 }, fileName, password),
    );
  }

  private activateDocument(
    candidate: PdfDocumentHandle,
    fileName: string,
    password?: string,
    bytes?: Uint8Array,
  ): DocumentInfo {
    const { pdfium, core } = this.requireModules();
    const permissions = bytes ? readPermissionInfo(bytes, password) : undefined;
    const { info, storeHandle, searchIndexHandle } = preparePdfDocument(
      pdfium,
      candidate,
      fileName || "PDF Document",
      permissions,
      core,
      bytes,
    );
    this.close();
    this.docHandle = candidate.docHandle;
    this.docBytesPtr = candidate.dataPtr;
    this.docBytesLength = bytes?.byteLength ?? 0;
    this.docPassword = password;
    this.permissionInfo = permissions;
    this.storeHandle = storeHandle;
    enableSecurityBytesCache(core);
    this.searchIndexHandle = searchIndexHandle;
    this.title = info.title;
    this.pages = info.pages;
    return info;
  }

  refreshDocumentInfo(): DocumentInfo {
    const { pdfium, docHandle } = this.requireDoc();
    // The active document was already edited, even if reading its outline fails.
    this.rotationLoaded.clear();
    this.pages = readPdfPagesInfo(pdfium, docHandle);
    return readPdfDocumentInfo(pdfium, docHandle, this.pages, this.title, this.permissionInfo);
  }

  requireDoc(): { pdfium: PdfiumModule; docHandle: number; pageCount: number; pages: PageInfo[] } {
    const { pdfium } = this.requireModules();
    if (!this.docHandle)
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    return { pdfium, docHandle: this.docHandle, pageCount: this.pages.length, pages: this.pages };
  }

  private loadPageHandle(
    pageIndex: number,
    failMsg: string,
  ): { pdfium: PdfiumModule; page: number; pageInfo: PageInfo } {
    const { pdfium, docHandle, pages } = this.requireDoc();
    const pageInfo = pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const page = pdfium._FPDF_LoadPage(docHandle, pageIndex);
    if (!page) {
      throw new VellumError("RENDER_FAILED", failMsg, { details: { pageIndex } });
    }
    if (!this.rotationLoaded.has(pageIndex)) {
      pageInfo.rotation = (((pdfium._FPDFPage_GetRotation(page) & 3) * 90) % 360) as Rotation;
      this.rotationLoaded.add(pageIndex);
    }
    return { pdfium, page, pageInfo };
  }

  renderPage(
    pageIndex: number,
    pixelWidth: number,
    pixelHeight: number,
    rotation: Rotation,
    drawnElsewhere?: OverlayAnnotations,
  ): ArrayBuffer {
    const { pdfium, page } = this.loadPageHandle(
      pageIndex,
      `Failed to load PDF page ${pageIndex + 1}`,
    );
    try {
      const size = [pixelWidth, pixelHeight] as const;
      return renderPageBitmapToRgba(pdfium, page, pageIndex, ...size, rotation, drawnElsewhere);
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }

  getPageText(pageIndex: number): PageTextContent {
    const { pdfium, page, pageInfo } = this.loadPageHandle(
      pageIndex,
      `Failed to load PDF page ${pageIndex + 1}`,
    );
    try {
      const content = extractPageText(pdfium, page, pageIndex, pageInfo.width, pageInfo.height);
      if (this.core && this.searchIndexHandle && !this.indexedPages.has(pageIndex)) {
        const rawText = readPageTextString(pdfium, this.docHandle, pageIndex);
        setSearchIndexPage(this.core, this.searchIndexHandle, pageIndex, rawText);
        this.indexedPages.add(pageIndex);
      }
      return content;
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const { pdfium, core } = this.requireModules();
    if (!this.docHandle)
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    // The JS regex path also works when the optional Rust search index is unavailable.
    if (options?.regex || (options?.wholeWord && this.searchIndexHandle)) {
      const pages = this.pages;
      const revision = this.contentRevision;
      const handle = this.docHandle;
      return searchWithRustIndex(
        pdfium,
        this.docHandle,
        core,
        this.searchIndexHandle,
        this.pages,
        this.indexedPages,
        (idx) => {
          const text = readPageTextString(pdfium, this.docHandle, idx);
          setSearchIndexPage(core, this.searchIndexHandle, idx, text);
          this.indexedPages.add(idx);
        },
        query,
        options,
        () =>
          this.pages === pages && this.docHandle === handle && this.contentRevision === revision,
      );
    }
    return searchDocument(pdfium, this.docHandle, this.pages, query, options);
  }

  /** Logically clears the Rust search index and indexed-page set for this document only (#1310). */
  clearSearchIndex(): void {
    this.requireDoc();
    this.indexedPages.clear();
    if (this.core && this.searchIndexHandle) clearSearchIndex(this.core, this.searchIndexHandle);
  }
  invalidateSearchIndex(pageIndices?: number[]): void {
    this.contentRevision++;
    if (!pageIndices) {
      this.indexedPages.clear();
      if (this.core && this.searchIndexHandle) clearSearchIndex(this.core, this.searchIndexHandle);
      return;
    }
    for (const pageIndex of pageIndices) {
      this.indexedPages.delete(pageIndex);
      if (this.core && this.searchIndexHandle) {
        setSearchIndexPage(this.core, this.searchIndexHandle, pageIndex, "");
      }
    }
  }

  getOrCreateFormHandle(): number {
    const { pdfium, docHandle } = this.requireDoc();
    if (this.formHandle) return this.formHandle;
    const infoPtr = checkedMalloc(pdfium, FORM_INFO_BYTES, "form fill info");
    pdfium.HEAPU8.fill(0, infoPtr, infoPtr + FORM_INFO_BYTES);
    pdfium.HEAP32[infoPtr >> 2] = 1;
    const handle = pdfium._FPDFDOC_InitFormFillEnvironment(docHandle, infoPtr);
    if (!handle) {
      pdfium._free(infoPtr);
      return 0;
    }
    this.formInfoPtr = infoPtr;
    this.formHandle = handle;
    return handle;
  }

  private destroyFormHandle(): void {
    if (this.pdfium && this.formHandle) {
      this.pdfium._FPDFDOC_ExitFormFillEnvironment(this.formHandle);
      this.formHandle = 0;
    }
    if (this.pdfium && this.formInfoPtr) {
      this.pdfium._free(this.formInfoPtr);
      this.formInfoPtr = 0;
    }
  }

  close(): void {
    this.destroyFormHandle();
    releaseCachedSecurityBytes(this.core);
    if (this.pdfium && this.docHandle) {
      this.pdfium._FPDF_CloseDocument(this.docHandle);
      this.docHandle = 0;
    }
    if (this.pdfium && this.docBytesPtr) {
      this.pdfium._free(this.docBytesPtr);
      this.docBytesPtr = 0;
      this.docBytesLength = 0;
    }
    if (this.core && this.storeHandle) {
      clearImportedPdfAnnotations(this.storeHandle);
      this.core._vellum_rs_store_destroy(this.storeHandle);
      this.storeHandle = 0;
    }
    if (this.core && this.searchIndexHandle) {
      clearSearchIndex(this.core, this.searchIndexHandle);
      destroySearchIndex(this.core, this.searchIndexHandle);
      this.searchIndexHandle = 0;
    }
    this.docPassword = undefined;
    this.permissionInfo = undefined;
    this.dirty = false;
    this.corrupted = false;
    this.indexedPages.clear();
    this.rotationLoaded.clear();
    this.pages = [];
  }

  /** Reloads PDF bytes in PDFium while keeping annotation store, undo history, title & password (#471). */
  reloadPdfBytesPreservingState(bytes: Uint8Array, nextPassword?: string | null): DocumentInfo {
    const { pdfium } = this.requireModules();
    const pwd = nextPassword === null ? undefined : (nextPassword ?? this.docPassword);
    const candidate = loadPdfBytesHandle(pdfium, bytes, pwd, true);
    const nextPerm = resolveReloadPermissionInfo(bytes, pwd, this.permissionInfo, nextPassword);
    const { info } = preparePdfDocument(pdfium, candidate, this.title, nextPerm);
    this.destroyFormHandle();
    releaseCachedSecurityBytes(this.core);
    enableSecurityBytesCache(this.core);
    if (this.docHandle) pdfium._FPDF_CloseDocument(this.docHandle);
    if (this.docBytesPtr) pdfium._free(this.docBytesPtr);
    this.docHandle = candidate.docHandle;
    this.docBytesPtr = candidate.dataPtr;
    this.docBytesLength = bytes.byteLength;
    this.docPassword = pwd;
    this.permissionInfo = nextPerm;
    this.corrupted = false;
    this.indexedPages.clear();
    this.rotationLoaded.clear();
    this.pages = info.pages;
    return info;
  }
  markCorrupted = (): void => {
    this.corrupted = true;
  };
  isCorrupted = (): boolean => this.corrupted;
  assertNotCorrupted(operation: string): void {
    if (!this.corrupted) return;
    const msg = `Cannot ${operation}: document state could not be restored after an error. Please reopen the document.`;
    throw new VellumError("PAGE_OPERATION_FAILED", msg);
  }
  requirePdfiumModule = (): PdfiumModule => this.requireModules().pdfium;
  hasDoc = (): boolean => this.docHandle !== 0;
  hasFullDocBytes = (): boolean => this.docBytesPtr !== 0 && this.docBytesLength > 0;
  getPassword = (): string | undefined => this.docPassword;
  getCore = (): VellumCoreModule | null => this.core;
  replaceStoreHandle(next: number): number {
    const prev = this.storeHandle;
    this.storeHandle = next;
    return prev;
  }
  readDocBytes(): Uint8Array {
    const { pdfium } = this.requireModules();
    if (!this.docHandle || !this.docBytesPtr || this.docBytesLength === 0)
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    return pdfium.HEAPU8.subarray(this.docBytesPtr, this.docBytesPtr + this.docBytesLength);
  }
  getContentRevision = (): number => this.contentRevision;
  markDirty = (): void => {
    this.contentRevision++;
    this.dirty = true;
  };
  isDirty = (): boolean => this.dirty;
  verifySignatures = (o?: import("../types.js").SignatureVerifyOptions): PdfSignatureReport =>
    verifyPdfSignaturesViaRust(this.requireModules().core, this.readDocBytes(), o);
  requireStore(): { core: VellumCoreModule; storeHandle: number } {
    const { core } = this.requireModules();
    if (!this.storeHandle)
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    return { core, storeHandle: this.storeHandle };
  }
  private requireModules(): { pdfium: PdfiumModule; core: VellumCoreModule } {
    if (!this.pdfium || !this.core)
      throw new VellumError("WASM_LOAD_FAILED", "Dual-WASM runtime is not initialized.");
    return { pdfium: this.pdfium, core: this.core };
  }
}
