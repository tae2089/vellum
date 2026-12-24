import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  OutlineItem,
  PageInfo,
  RenderOptions,
} from "../types.js";

// biome-ignore-start lint/style/useNamingConvention: External Emscripten C ABI symbols
interface EmscriptenModule {
  _malloc(size: number): number;
  _free(ptr: number): void;
  _vellum_open_pdf(dataPtr: number, length: number, passwordPtr: number): number;
  _vellum_close_pdf(handle: number): void;
  _vellum_get_page_count(handle: number): number;
  _vellum_get_page_size(handle: number, pageIndex: number, outW: number, outH: number): number;
  _vellum_render_page(
    handle: number,
    pageIndex: number,
    width: number,
    height: number,
    rotationQuarterTurns: number,
    rgbaOutPtr: number,
  ): number;
  _vellum_get_outline_json(handle: number): number;
  _vellum_free_buffer(ptr: number): void;
  UTF8ToString(ptr: number): string;
  stringToUTF8(str: string, outPtr: number, maxBytes: number): void;
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
}
// biome-ignore-end lint/style/useNamingConvention: External Emscripten C ABI symbols

type ModuleFactory = (opts?: {
  locateFile?: (file: string) => string;
}) => Promise<EmscriptenModule>;

export class PdfWasmDocumentAdapter implements DocumentAdapter {
  readonly id = "pdf-wasm";
  private module: EmscriptenModule | null = null;
  private docHandle = 0;
  private pages: PageInfo[] = [];

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    if (mimeType.toLowerCase().includes("pdf") || fileName.toLowerCase().endsWith(".pdf")) {
      return true;
    }
    // "%PDF-" header check
    return (
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    );
  }

  private async ensureModule(assetsPath: string): Promise<EmscriptenModule> {
    if (this.module) return this.module;

    if (typeof self !== "undefined" && !self.crossOriginIsolated) {
      throw new VellumError(
        "COOP_COEP_MISSING",
        "Vellum PDF WASM engine requires SharedArrayBuffer (crossOriginIsolated=true). " +
          "Serve the page with Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.",
      );
    }

    const base = assetsPath.replace(/\/+$/, "");
    const wasmDir = `${base}/wasm`;
    const entryUrl = `${wasmDir}/vellum_engine.mjs`;

    let factory: ModuleFactory;
    try {
      const imported = (await import(/* @vite-ignore */ entryUrl)) as { default: ModuleFactory };
      factory = imported.default;
    } catch (err) {
      throw new VellumError(
        "WASM_LOAD_FAILED",
        `Failed to load Vellum WASM engine at "${entryUrl}". ` +
          `Build the unified Rust+PDFium WASM module first via "pnpm build:wasm:docker" or "pnpm build:wasm". ` +
          `(${err instanceof Error ? err.message : String(err)})`,
        { cause: err, details: { entryUrl } },
      );
    }

    this.module = await factory({
      locateFile: (file: string) => `${wasmDir}/${file}`,
    });
    return this.module;
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    const assetsPath = options.assetsPath ?? "/vellum-assets";
    const mod = await this.ensureModule(assetsPath);

    const dataPtr = mod._malloc(source.bytes.byteLength);
    let passPtr = 0;
    try {
      mod.HEAPU8.set(source.bytes, dataPtr);
      if (options.password) {
        const passLen = options.password.length * 4 + 1;
        passPtr = mod._malloc(passLen);
        mod.stringToUTF8(options.password, passPtr, passLen);
      }

      const handle = mod._vellum_open_pdf(dataPtr, source.bytes.byteLength, passPtr);
      if (!handle) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          "PDFium failed to open PDF document (corrupted file or invalid password).",
        );
      }
      this.docHandle = handle;
    } finally {
      mod._free(dataPtr);
      if (passPtr) mod._free(passPtr);
    }

    const pageCount = mod._vellum_get_page_count(this.docHandle);
    const pages: PageInfo[] = [];
    const sizeBufPtr = mod._malloc(8);
    try {
      for (let i = 0; i < pageCount; i++) {
        const ok = mod._vellum_get_page_size(this.docHandle, i, sizeBufPtr, sizeBufPtr + 4);
        const width = ok ? mod.HEAPF32[sizeBufPtr >> 2] : 612;
        const height = ok ? mod.HEAPF32[(sizeBufPtr + 4) >> 2] : 792;
        pages.push({ pageIndex: i, width, height, rotation: 0 });
      }
    } finally {
      mod._free(sizeBufPtr);
    }
    this.pages = pages;

    let outline: OutlineItem[] = [];
    const outlinePtr = mod._vellum_get_outline_json(this.docHandle);
    if (outlinePtr) {
      try {
        outline = JSON.parse(mod.UTF8ToString(outlinePtr)) as OutlineItem[];
      } finally {
        mod._vellum_free_buffer(outlinePtr);
      }
    }

    return {
      title: source.fileName || "PDF Document",
      mimeType: "application/pdf",
      pageCount,
      pages,
      outline,
    };
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.module || !this.docHandle) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "PDF document is not loaded.");
    }
    const pageInfo = this.pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PDF page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }

    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = options.rotation ?? 0;
    const swapped = rotation === 90 || rotation === 270;

    const cssWidth = Math.max(
      1,
      Math.round((swapped ? pageInfo.height : pageInfo.width) * options.scale),
    );
    const cssHeight = Math.max(
      1,
      Math.round((swapped ? pageInfo.width : pageInfo.height) * options.scale),
    );
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));

    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;

    const byteSize = pixelWidth * pixelHeight * 4;
    const rgbaPtr = this.module._malloc(byteSize);
    try {
      const ok = this.module._vellum_render_page(
        this.docHandle,
        pageIndex,
        pixelWidth,
        pixelHeight,
        rotation / 90,
        rgbaPtr,
      );
      if (!ok) {
        throw new VellumError("RENDER_FAILED", `Failed to render PDF page ${pageIndex + 1}`, {
          details: { pageIndex },
        });
      }

      // Copy from SharedArrayBuffer-backed WASM heap into a non-shared Uint8ClampedArray for ImageData
      const pixels = new Uint8ClampedArray(byteSize);
      pixels.set(this.module.HEAPU8.subarray(rgbaPtr, rgbaPtr + byteSize));

      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.putImageData(new ImageData(pixels, pixelWidth, pixelHeight), 0, 0);
      }
    } finally {
      this.module._free(rgbaPtr);
    }
  }

  dispose(): void {
    if (this.module && this.docHandle) {
      this.module._vellum_close_pdf(this.docHandle);
      this.docHandle = 0;
    }
    this.pages = [];
  }
}
