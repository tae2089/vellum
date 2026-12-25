import { VellumError } from "../errors.js";
import type {
  DocumentInfo,
  PageInfo,
  PageTextContent,
  PdfSignatureReport,
  Rotation,
  SearchOptions,
  SearchResult,
} from "../types.js";
import { collectOutline } from "./pdfium-outline.js";
import { loadPdfBytesHandle } from "./pdfium-page-ops.js";
import { searchDocument } from "./pdfium-search.js";
import { extractPageText } from "./pdfium-text.js";
import type { PdfiumModule, PdfiumModuleConfig, VellumCoreModule } from "./pdfium-types.js";
import { assertSafeRenderDimensions, MAX_PDF_PAGE_COUNT } from "./render-limits.js";
import {
  clearSearchIndex,
  createSearchIndex,
  destroySearchIndex,
  searchWithRustIndex,
  setSearchIndexPage,
} from "./search-index-bridge.js";
import { verifyPdfSignaturesViaRust } from "./security-bridge.js";
import { checkedMalloc } from "./wasm-memory.js";

type VellumCoreFactory = (opts?: {
  locateFile?: (file: string) => string;
}) => Promise<VellumCoreModule>;

const FPDF_BITMAP_BGRA = 4;
const FPDF_ANNOT = 0x01;
const FPDF_LCD_TEXT = 0x02;
const PDFIUM_BUILD_TAG = "chromium/8230";

function swizzleBgraToRgba(src: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const pixelCount = width * height;
  const dst = new Uint8ClampedArray(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    dst[offset] = src[offset + 2];
    dst[offset + 1] = src[offset + 1];
    dst[offset + 2] = src[offset];
    dst[offset + 3] = src[offset + 3];
  }
  return dst;
}

async function loadPdfiumModule(wasmBaseUrl: string): Promise<PdfiumModule> {
  const scriptUrl = `${wasmBaseUrl}/pdfium.js`;
  const res = await fetch(scriptUrl);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} while fetching ${scriptUrl}`);
  }
  const scriptText = await res.text();

  return new Promise<PdfiumModule>((resolve, reject) => {
    let moduleRef: PdfiumModuleConfig | null = null;
    const config: PdfiumModuleConfig = {
      locateFile: (file: string) => `${wasmBaseUrl}/${file}`,
      onRuntimeInitialized: () => {
        const initialized = moduleRef as unknown as PdfiumModule;
        initialized._FPDF_InitLibrary();
        resolve(initialized);
      },
      onAbort: (reason: unknown) => {
        reject(new Error(`PDFium WASM aborted: ${String(reason)}`));
      },
    };
    moduleRef = config;
    try {
      const runner = new Function("Module", scriptText) as (mod: PdfiumModuleConfig) => void;
      runner(config);
    } catch (err) {
      reject(err);
    }
  });
}

async function loadVellumCoreModule(wasmBaseUrl: string): Promise<VellumCoreModule> {
  const entryUrl = `${wasmBaseUrl}/vellum_core.mjs`;
  const imported = (await import(/* @vite-ignore */ entryUrl)) as { default: VellumCoreFactory };
  return imported.default({ locateFile: (file: string) => `${wasmBaseUrl}/${file}` });
}

export class PdfiumRuntime {
  private pdfium: PdfiumModule | null = null;
  private core: VellumCoreModule | null = null;
  private docHandle = 0;
  private docBytesPtr = 0;
  private docBytesLength = 0;
  private docPassword: string | undefined;
  private storeHandle = 0;
  private searchIndexHandle = 0;
  private readonly indexedPages = new Set<number>();
  private title = "PDF Document";
  private pages: PageInfo[] = [];
  private dirty = false;

  async init(wasmBaseUrl: string): Promise<string> {
    if (this.pdfium && this.core) return this.readEngineVersion(this.core);
    const base = wasmBaseUrl.replace(/\/+$/, "");
    try {
      const [pdfium, core] = await Promise.all([
        loadPdfiumModule(base),
        loadVellumCoreModule(base),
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
    this.storeHandle = core._vellum_rs_store_create();
    this.searchIndexHandle = createSearchIndex(core);
    this.indexedPages.clear();
    this.title = fileName || "PDF Document";
    this.dirty = false;
    return this.refreshDocumentInfo();
  }

  refreshDocumentInfo(): DocumentInfo {
    const { pdfium, docHandle } = this.requireDoc();
    const pages = this.readPages(pdfium, docHandle);
    this.pages = pages;

    const firstBookmark = pdfium._FPDFBookmark_GetFirstChild(docHandle, 0);
    const outline = firstBookmark ? collectOutline(pdfium, docHandle, firstBookmark) : [];

    return {
      title: this.title,
      mimeType: "application/pdf",
      pageCount: pages.length,
      pages,
      outline,
    };
  }

  requireDoc(): { pdfium: PdfiumModule; docHandle: number; pageCount: number; pages: PageInfo[] } {
    const { pdfium } = this.requireModules();
    if (!this.docHandle)
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    return { pdfium, docHandle: this.docHandle, pageCount: this.pages.length, pages: this.pages };
  }

  private readPages(pdfium: PdfiumModule, docHandle: number): PageInfo[] {
    const count = pdfium._FPDF_GetPageCount(docHandle);
    if (count <= 0 || count > MAX_PDF_PAGE_COUNT) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `PDF page count (${count}) exceeds maximum allowed (${MAX_PDF_PAGE_COUNT}).`,
      );
    }
    const pages: PageInfo[] = [];
    const sizePtr = checkedMalloc(pdfium, 16, "page size");
    try {
      for (let i = 0; i < count; i++) {
        const ok = pdfium._FPDF_GetPageSizeByIndex(docHandle, i, sizePtr, sizePtr + 8);
        const width = ok ? pdfium.HEAPF64[sizePtr >> 3] : 612;
        const height = ok ? pdfium.HEAPF64[(sizePtr + 8) >> 3] : 792;
        const page = pdfium._FPDF_LoadPage(docHandle, i);
        let rotation: Rotation = 0;
        if (page) {
          rotation = (((pdfium._FPDFPage_GetRotation(page) & 3) * 90) % 360) as Rotation;
          pdfium._FPDF_ClosePage(page);
        }
        pages.push({ pageIndex: i, width, height, rotation });
      }
    } finally {
      pdfium._free(sizePtr);
    }
    return pages;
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
    return { pdfium, page, pageInfo };
  }

  renderPage(
    pageIndex: number,
    pixelWidth: number,
    pixelHeight: number,
    rotation: Rotation,
  ): ArrayBuffer {
    assertSafeRenderDimensions(pixelWidth, pixelHeight);
    const { pdfium, page } = this.loadPageHandle(
      pageIndex,
      `Failed to load PDF page ${pageIndex + 1}`,
    );

    const byteSize = pixelWidth * pixelHeight * 4;
    const bufPtr = checkedMalloc(pdfium, byteSize, "render bitmap");
    const bitmap = pdfium._FPDFBitmap_CreateEx(
      pixelWidth,
      pixelHeight,
      FPDF_BITMAP_BGRA,
      bufPtr,
      pixelWidth * 4,
    );

    if (!bitmap) {
      pdfium._free(bufPtr);
      pdfium._FPDF_ClosePage(page);
      throw new VellumError(
        "RENDER_FAILED",
        `Failed to allocate bitmap for page ${pageIndex + 1}`,
        {
          details: { pageIndex },
        },
      );
    }

    try {
      pdfium._FPDFBitmap_FillRect(bitmap, 0, 0, pixelWidth, pixelHeight, 0xffffffff);
      pdfium._FPDF_RenderPageBitmap(
        bitmap,
        page,
        0,
        0,
        pixelWidth,
        pixelHeight,
        (rotation / 90) & 3,
        FPDF_ANNOT | FPDF_LCD_TEXT,
      );
      const rgba = swizzleBgraToRgba(
        pdfium.HEAPU8.subarray(bufPtr, bufPtr + byteSize),
        pixelWidth,
        pixelHeight,
      );
      return rgba.buffer as ArrayBuffer;
    } finally {
      pdfium._FPDFBitmap_Destroy(bitmap);
      pdfium._free(bufPtr);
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

  search(query: string, options?: SearchOptions): SearchResult {
    const { pdfium, core } = this.requireModules();
    if (!this.docHandle)
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    if ((options?.regex || options?.wholeWord) && this.searchIndexHandle) {
      return searchWithRustIndex(
        pdfium,
        this.docHandle,
        core,
        this.searchIndexHandle,
        this.pages,
        this.indexedPages,
        (idx) => {
          this.getPageText(idx);
        },
        query,
        options,
      );
    }
    return searchDocument(pdfium, this.docHandle, this.pages, query, options);
  }

  invalidateSearchIndex(pageIndices?: number[]): void {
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

  close(): void {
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
    this.dirty = false;
    this.indexedPages.clear();
    this.pages = [];
  }

  /** Reloads PDF bytes in PDFium while keeping annotation store, undo history, title & password (#471). */
  reloadPdfBytesPreservingState(bytes: Uint8Array): DocumentInfo {
    const { pdfium } = this.requireModules();
    const { docHandle, dataPtr } = loadPdfBytesHandle(pdfium, bytes, this.docPassword, true);
    if (this.docHandle) pdfium._FPDF_CloseDocument(this.docHandle);
    if (this.docBytesPtr) pdfium._free(this.docBytesPtr);
    this.docHandle = docHandle;
    this.docBytesPtr = dataPtr;
    this.docBytesLength = bytes.byteLength;
    this.indexedPages.clear();
    return this.refreshDocumentInfo();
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
