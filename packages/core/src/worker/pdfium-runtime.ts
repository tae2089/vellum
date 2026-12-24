import { VellumError } from "../errors.js";
import type { DocumentInfo, OutlineItem, PageInfo, Rotation } from "../types.js";

// biome-ignore-start lint/style/useNamingConvention: External PDFium & Rust Emscripten C ABI symbols
interface PdfiumModule {
  _malloc(size: number): number;
  _free(ptr: number): void;
  _FPDF_InitLibrary(): void;
  _FPDF_LoadMemDocument(dataPtr: number, length: number, passwordPtr: number): number;
  _FPDF_CloseDocument(doc: number): void;
  _FPDF_GetPageCount(doc: number): number;
  _FPDF_GetPageSizeByIndex(doc: number, pageIndex: number, outW: number, outH: number): number;
  _FPDF_LoadPage(doc: number, pageIndex: number): number;
  _FPDF_ClosePage(page: number): void;
  _FPDFBitmap_CreateEx(
    width: number,
    height: number,
    format: number,
    firstScan: number,
    stride: number,
  ): number;
  _FPDFBitmap_FillRect(
    bitmap: number,
    left: number,
    top: number,
    width: number,
    height: number,
    color: number,
  ): void;
  _FPDFBitmap_Destroy(bitmap: number): void;
  _FPDF_RenderPageBitmap(
    bitmap: number,
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    flags: number,
  ): void;
  _FPDFBookmark_GetFirstChild(doc: number, bookmark: number): number;
  _FPDFBookmark_GetNextSibling(doc: number, bookmark: number): number;
  _FPDFBookmark_GetTitle(bookmark: number, buffer: number, bufLen: number): number;
  _FPDFBookmark_GetDest(doc: number, bookmark: number): number;
  _FPDFDest_GetDestPageIndex(doc: number, dest: number): number;
  HEAPU8: Uint8Array;
  HEAPF64: Float64Array;
}

interface VellumCoreModule {
  _malloc(size: number): number;
  _free(ptr: number): void;
  _vellum_rs_version(): number;
  _vellum_rs_free_string(ptr: number): void;
  _vellum_rs_store_create(): number;
  _vellum_rs_store_destroy(store: number): void;
  _vellum_rs_store_export_xfdf(store: number): number;
  UTF8ToString(ptr: number): string;
}

interface PdfiumModuleConfig {
  locateFile: (file: string) => string;
  onRuntimeInitialized: () => void;
  onAbort: (reason: unknown) => void;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium & Rust Emscripten C ABI symbols

type VellumCoreFactory = (opts?: {
  locateFile?: (file: string) => string;
}) => Promise<VellumCoreModule>;

const FPDF_BITMAP_BGRA = 4;
const FPDF_ANNOT = 0x01;
const FPDF_LCD_TEXT = 0x02;

const textEncoder = new TextEncoder();
const utf16Decoder = new TextDecoder("utf-16le");

function allocUtf8String(mod: PdfiumModule, value: string): number {
  const encoded = textEncoder.encode(value);
  const ptr = mod._malloc(encoded.byteLength + 1);
  mod.HEAPU8.set(encoded, ptr);
  mod.HEAPU8[ptr + encoded.byteLength] = 0;
  return ptr;
}

function decodeBookmarkTitle(pdfium: PdfiumModule, bookmark: number): string {
  const byteLen = pdfium._FPDFBookmark_GetTitle(bookmark, 0, 0);
  if (byteLen <= 2) {
    return "";
  }
  const bufPtr = pdfium._malloc(byteLen);
  try {
    pdfium._FPDFBookmark_GetTitle(bookmark, bufPtr, byteLen);
    const slice = pdfium.HEAPU8.subarray(bufPtr, bufPtr + byteLen - 2);
    return utf16Decoder.decode(slice);
  } finally {
    pdfium._free(bufPtr);
  }
}

function collectOutline(pdfium: PdfiumModule, doc: number, firstBookmark: number): OutlineItem[] {
  const items: OutlineItem[] = [];
  let current = firstBookmark;
  while (current) {
    const title = decodeBookmarkTitle(pdfium, current);
    const dest = pdfium._FPDFBookmark_GetDest(doc, current);
    const rawPageIdx = dest ? pdfium._FPDFDest_GetDestPageIndex(doc, dest) : -1;
    const child = pdfium._FPDFBookmark_GetFirstChild(doc, current);
    items.push({
      title,
      pageIndex: rawPageIdx >= 0 ? rawPageIdx : null,
      children: child ? collectOutline(pdfium, doc, child) : [],
    });
    current = pdfium._FPDFBookmark_GetNextSibling(doc, current);
  }
  return items;
}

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
  return imported.default({
    locateFile: (file: string) => `${wasmBaseUrl}/${file}`,
  });
}

export class PdfiumRuntime {
  private pdfium: PdfiumModule | null = null;
  private core: VellumCoreModule | null = null;
  private docHandle = 0;
  private docBytesPtr = 0;
  private storeHandle = 0;
  private pages: PageInfo[] = [];

  async init(wasmBaseUrl: string): Promise<string> {
    if (this.pdfium && this.core) {
      return this.readEngineVersion(this.core);
    }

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
    if (!ptr) {
      return "unknown";
    }
    try {
      return `${core.UTF8ToString(ptr)}+pdfium-wasm`;
    } finally {
      core._vellum_rs_free_string(ptr);
    }
  }

  open(bytes: Uint8Array, fileName: string, password?: string): DocumentInfo {
    const { pdfium, core } = this.requireModules();
    this.close();

    const dataPtr = pdfium._malloc(bytes.byteLength);
    let passPtr = 0;
    try {
      pdfium.HEAPU8.set(bytes, dataPtr);
      if (password) {
        passPtr = allocUtf8String(pdfium, password);
      }
      const handle = pdfium._FPDF_LoadMemDocument(dataPtr, bytes.byteLength, passPtr);
      if (!handle) {
        pdfium._free(dataPtr);
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          "PDFium failed to open PDF document (corrupted file or invalid password).",
        );
      }
      this.docHandle = handle;
      this.docBytesPtr = dataPtr;
      this.storeHandle = core._vellum_rs_store_create();
    } finally {
      if (passPtr) {
        pdfium._free(passPtr);
      }
    }

    const pages = this.readPages(pdfium, this.docHandle);
    this.pages = pages;

    const firstBookmark = pdfium._FPDFBookmark_GetFirstChild(this.docHandle, 0);
    const outline = firstBookmark ? collectOutline(pdfium, this.docHandle, firstBookmark) : [];

    return {
      title: fileName || "PDF Document",
      mimeType: "application/pdf",
      pageCount: pages.length,
      pages,
      outline,
    };
  }

  private readPages(pdfium: PdfiumModule, docHandle: number): PageInfo[] {
    const count = pdfium._FPDF_GetPageCount(docHandle);
    const pages: PageInfo[] = [];
    const sizePtr = pdfium._malloc(16);
    try {
      for (let i = 0; i < count; i++) {
        const ok = pdfium._FPDF_GetPageSizeByIndex(docHandle, i, sizePtr, sizePtr + 8);
        const width = ok ? pdfium.HEAPF64[sizePtr >> 3] : 612;
        const height = ok ? pdfium.HEAPF64[(sizePtr + 8) >> 3] : 792;
        pages.push({ pageIndex: i, width, height, rotation: 0 });
      }
    } finally {
      pdfium._free(sizePtr);
    }
    return pages;
  }

  renderPage(
    pageIndex: number,
    pixelWidth: number,
    pixelHeight: number,
    rotation: Rotation,
  ): ArrayBuffer {
    const { pdfium } = this.requireModules();
    if (!this.docHandle) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    }
    if (!this.pages[pageIndex]) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }

    const page = pdfium._FPDF_LoadPage(this.docHandle, pageIndex);
    if (!page) {
      throw new VellumError("RENDER_FAILED", `Failed to load PDF page ${pageIndex + 1}`, {
        details: { pageIndex },
      });
    }

    const byteSize = pixelWidth * pixelHeight * 4;
    const bufPtr = pdfium._malloc(byteSize);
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

  exportXfdf(): string {
    const { core } = this.requireModules();
    if (!this.storeHandle) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    }
    const ptr = core._vellum_rs_store_export_xfdf(this.storeHandle);
    if (!ptr) {
      return "";
    }
    try {
      return core.UTF8ToString(ptr);
    } finally {
      core._vellum_rs_free_string(ptr);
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
    }
    if (this.core && this.storeHandle) {
      this.core._vellum_rs_store_destroy(this.storeHandle);
      this.storeHandle = 0;
    }
    this.pages = [];
  }

  private requireModules(): { pdfium: PdfiumModule; core: VellumCoreModule } {
    if (!this.pdfium || !this.core) {
      throw new VellumError("WASM_LOAD_FAILED", "Dual-WASM runtime is not initialized.");
    }
    return { pdfium: this.pdfium, core: this.core };
  }
}
