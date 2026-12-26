import { VellumError } from "../errors.js";
import { getDocumentPermissionSummary } from "../pdf-encryption-inspect.js";
import { hasPdfByteToken } from "../pdf-object-parser.js";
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
import { loadPdfiumModule, loadVellumCoreModule } from "./pdfium-loader.js";
import { collectOutline } from "./pdfium-outline.js";
import { loadPdfBytesHandle } from "./pdfium-page-ops.js";
import { readPdfPagesInfo, renderPageBitmapToRgba } from "./pdfium-runtime-pages.js";
import { readPageTextString, searchDocument } from "./pdfium-search.js";
import { extractPageText } from "./pdfium-text.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";
import {
  clearSearchIndex,
  createSearchIndex,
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
const PDFIUM_BUILD_TAG = "chromium/8230";

type PermissionInfo = Pick<DocumentInfo, "permissions" | "openedWithOwnerPassword">;

function readPermissionInfo(bytes: Uint8Array, password?: string): PermissionInfo | undefined {
  // Skip full inspection for ordinary PDFs without allocating a decoded copy.
  if (!hasPdfByteToken(bytes, "/Encrypt")) return;
  try {
    const summary = getDocumentPermissionSummary(bytes, password);
    if (!summary) return;
    return {
      permissions: summary.permissions,
      openedWithOwnerPassword: summary.openedWithOwnerPassword,
    };
  } catch {
    // Advisory metadata may be unavailable even when PDFium can open the document.
    return;
  }
}

export class PdfiumRuntime {
  private pdfium: PdfiumModule | null = null;
  private core: VellumCoreModule | null = null;
  private docHandle = 0;
  private docBytesPtr = 0;
  private docBytesLength = 0;
  private docPassword: string | undefined;
  private permissionInfo: PermissionInfo | undefined;
  private storeHandle = 0;
  private formHandle = 0;
  private formInfoPtr = 0;
  private searchIndexHandle = 0;
  private searchRevision = 0;
  private readonly indexedPages = new Set<number>();
  private readonly rotationLoaded = new Set<number>();
  private title = "PDF Document";
  private pages: PageInfo[] = [];
  private dirty = false;
  private corrupted = false;

  constructor(private readonly guard?: PdfWorkerGuard) {}

  async init(wasmBaseUrl: string): Promise<string> {
    this.guard?.assertActive();
    if (this.pdfium && this.core) return this.readEngineVersion(this.core);
    const base = wasmBaseUrl.replace(/\/+$/, "");
    try {
      const [pdfium, core] = await Promise.all([
        loadPdfiumModule(base, undefined, undefined, this.guard),
        loadVellumCoreModule(base, undefined, this.guard),
      ]);
      this.pdfium = pdfium;
      this.core = core;
      return this.readEngineVersion(core);
    } catch (err) {
      throw new VellumError(
        "WASM_LOAD_FAILED",
        `Failed to load dual-WASM modules from "${base}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err, details: { wasmBaseUrl: base } },
      );
    }
  }

  private readEngineVersion(core: VellumCoreModule): string {
    const ptr = core._vellum_rs_version();
    if (!ptr) return "unknown";
    try {
      return `${core.UTF8ToString(ptr)}+pdfium-wasm(${PDFIUM_BUILD_TAG})`;
    } finally {
      core._vellum_rs_free_string(ptr);
    }
  }

  open(bytes: Uint8Array, fileName: string, password?: string): DocumentInfo {
    const { pdfium, core } = this.requireModules();
    // Open & validate before closing the current document so failed/cancelled opens preserve it (#608).
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes, password, false);
    this.close();
    this.docHandle = docHandle;
    this.docBytesPtr = dataPtr;
    this.docBytesLength = bytes.byteLength;
    this.docPassword = password;
    this.permissionInfo = readPermissionInfo(bytes, password);
    this.storeHandle = core._vellum_rs_store_create();
    enableSecurityBytesCache(core);
    this.searchIndexHandle = createSearchIndex(core);
    this.indexedPages.clear();
    this.rotationLoaded.clear();
    this.title = fileName || "PDF Document";
    this.dirty = false;
    return this.refreshDocumentInfo();
  }

  refreshDocumentInfo(): DocumentInfo {
    const { pdfium, docHandle } = this.requireDoc();
    this.rotationLoaded.clear();
    const pages = readPdfPagesInfo(pdfium, docHandle);
    this.pages = pages;

    const firstBookmark = pdfium._FPDFBookmark_GetFirstChild(docHandle, 0);
    const outline = firstBookmark ? collectOutline(pdfium, docHandle, firstBookmark) : [];

    return {
      title: this.title,
      mimeType: "application/pdf",
      pageCount: pages.length,
      pages,
      outline,
      ...this.permissionInfo,
    };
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
  ): ArrayBuffer {
    const { pdfium, page } = this.loadPageHandle(
      pageIndex,
      `Failed to load PDF page ${pageIndex + 1}`,
    );
    try {
      return renderPageBitmapToRgba(pdfium, page, pageIndex, pixelWidth, pixelHeight, rotation);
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
        setSearchIndexPage(this.core, this.searchIndexHandle, pageIndex, content.fullText);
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
      const revision = this.searchRevision;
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
        () => this.pages === pages && this.docHandle === handle && this.searchRevision === revision,
      );
    }
    return searchDocument(pdfium, this.docHandle, this.pages, query, options);
  }

  invalidateSearchIndex(pageIndices?: number[]): void {
    this.searchRevision++;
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
  reloadPdfBytesPreservingState(bytes: Uint8Array): DocumentInfo {
    const { pdfium } = this.requireModules();
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes, this.docPassword, true);
    this.destroyFormHandle();
    releaseCachedSecurityBytes(this.core);
    enableSecurityBytesCache(this.core);
    if (this.docHandle) pdfium._FPDF_CloseDocument(this.docHandle);
    if (this.docBytesPtr) pdfium._free(this.docBytesPtr);
    this.docHandle = docHandle;
    this.docBytesPtr = dataPtr;
    this.docBytesLength = bytes.byteLength;
    this.corrupted = false;
    this.indexedPages.clear();
    this.rotationLoaded.clear();
    return this.refreshDocumentInfo();
  }
  markCorrupted(): void {
    this.corrupted = true;
  }
  isCorrupted(): boolean {
    return this.corrupted;
  }
  assertNotCorrupted(operation: string): void {
    if (this.corrupted) {
      throw new VellumError(
        "PAGE_OPERATION_FAILED",
        `Cannot ${operation}: document state could not be restored after an error. Please reopen the document.`,
      );
    }
  }
  openExternalDocHandle(docHandle: number, fileName: string, password?: string): DocumentInfo {
    const { core } = this.requireModules();
    this.close();
    this.docHandle = docHandle;
    this.docBytesPtr = 0;
    this.docBytesLength = 0;
    this.docPassword = password;
    this.storeHandle = core._vellum_rs_store_create();
    enableSecurityBytesCache(core);
    this.searchIndexHandle = createSearchIndex(core);
    this.indexedPages.clear();
    this.rotationLoaded.clear();
    this.title = fileName || "PDF Document";
    this.dirty = false;
    return this.refreshDocumentInfo();
  }
  requirePdfiumModule(): PdfiumModule {
    return this.requireModules().pdfium;
  }
  hasFullDocBytes(): boolean {
    return this.docBytesPtr !== 0 && this.docBytesLength > 0;
  }
  getPassword(): string | undefined {
    return this.docPassword;
  }
  getCore(): VellumCoreModule | null {
    return this.core;
  }
  readDocBytes(): Uint8Array {
    const { pdfium } = this.requireModules();
    if (!this.docHandle || !this.docBytesPtr || this.docBytesLength === 0)
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    return pdfium.HEAPU8.subarray(this.docBytesPtr, this.docBytesPtr + this.docBytesLength);
  }
  markDirty(): void {
    this.searchRevision++;
    this.dirty = true;
  }
  isDirty(): boolean {
    return this.dirty;
  }
  verifySignatures(options?: import("../types.js").SignatureVerifyOptions): PdfSignatureReport {
    return verifyPdfSignaturesViaRust(this.requireModules().core, this.readDocBytes(), options);
  }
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
