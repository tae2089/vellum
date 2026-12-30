import { appendFontWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import {
  defaultWebFontLoader,
  extractSvgFontFamilies,
  rewriteSvgWithWebFonts,
  type WebFontLoader,
} from "../fonts/font-loader.js";
import { FontScope } from "../fonts/font-scope.js";
import { assertSaveEncryptionSupported } from "../save-options.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageInfo,
  PageTextContent,
  RenderOptions,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
} from "../types.js";
import { resolveSafeWasmBaseUrl } from "../url-policy.js";
import type { HwpEditOperation, HwpEditResult } from "../worker/hwp-edit-ops.js";
import {
  convertHwpPagesToPdfBytes,
  type HwpExportOptions,
  type HwpExportResult,
} from "../worker/hwp-export-ops.js";
import { HwpWorkerClient } from "../worker/hwp-worker-client.js";
import {
  applyCanvasRenderSize,
  clampDocumentPages,
  resolveCanvasRenderSize,
} from "./canvas-limits.js";
import { isCfbfMagic, sniffCfbfKind } from "./cfbf-reader.js";
import { buildSlimHwpOle2 } from "./hwp-ole2-slim.js";
import { buildSlimHwpxArchive } from "./hwpx-slim-stream.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";
import { isZipBuffer } from "./office-zip.js";
import { initDocumentWorker, WorkerDocumentLoad } from "./worker-document-load.js";
import { isHmlXmlMagic, sniffZipDocumentKind } from "./zip-format-sniff.js";

export interface HwpWorkerClientLike {
  init(
    wasmBaseUrl: string,
    policy?: EngineOptions["trustedTypesPolicy"],
    assetIntegrity?: EngineOptions["assetIntegrity"],
  ): Promise<string>;
  open(bytes: Uint8Array, fileName: string, password?: string): Promise<DocumentInfo>;
  renderPageSvg(pageIndex: number): Promise<string>;
  getPageText(pageIndex: number): Promise<PageTextContent>;
  search(query: string, options?: SearchOptions): Promise<SearchResult>;
  configureTimeouts?(timeouts?: { initTimeoutMs?: number; requestTimeoutMs?: number }): void;
  applyEdit?(command: HwpEditOperation): Promise<HwpEditResult>;
  exportDocument?(options: HwpExportOptions): Promise<HwpExportResult>;
  dispose(): void;
}

async function rasterizeSvgToCanvas(
  svg: string,
  canvas: HTMLCanvasElement,
  pageInfo: PageInfo,
  options: RenderOptions,
  current: () => boolean,
  onWarning?: (warning: string) => void,
): Promise<void> {
  const dpr =
    options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
  const rotation = options.rotation ?? 0;
  const swapped = rotation === 90 || rotation === 270;
  const renderSize = applyCanvasRenderSize(
    canvas,
    resolveCanvasRenderSize(pageInfo.width, pageInfo.height, options.scale, dpr, rotation, "HWP"),
  );
  if (renderSize.warning) onWarning?.(renderSize.warning);

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }

  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new VellumError("RENDER_FAILED", "Failed to rasterize HWP SVG."));
      el.src = url;
    });
    if (!current()) return;
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const drawW = swapped ? canvas.height : canvas.width;
    const drawH = swapped ? canvas.width : canvas.height;
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class HwpWasmDocumentAdapter implements DocumentAdapter {
  readonly id = "hwp-wasm";
  readonly supportsRandomAccess = true;
  private workerClient: HwpWorkerClientLike;
  private readonly hasCustomWorkerClient: boolean;
  private readonly requests: WorkerDocumentLoad<HwpWorkerClientLike>;
  private readonly fontLoader: WebFontLoader;
  private pages: PageInfo[] = [];
  private loaded = false;
  private customFontUrl: string | null = null;
  private fontIntegrity?: EngineOptions["fontIntegrity"];
  private fontScope?: FontScope;
  private documentInfo?: DocumentInfo;
  private disableBrowserFontSubstitution = false;

  constructor(
    workerClient?: HwpWorkerClientLike,
    fontLoader: WebFontLoader = defaultWebFontLoader,
  ) {
    this.hasCustomWorkerClient = Boolean(workerClient);
    this.workerClient = workerClient ?? new HwpWorkerClient();
    this.requests = new WorkerDocumentLoad<HwpWorkerClientLike>(
      workerClient ? undefined : () => new HwpWorkerClient(),
    );
    this.fontLoader = fontLoader;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    const genericZipMime =
      !lowerMime || lowerMime === "application/octet-stream" || lowerMime === "application/zip";
    const isHwpx =
      lowerName.endsWith(".hwpx") ||
      lowerMime.includes("hwpx") ||
      (genericZipMime && sniffZipDocumentKind(bytes) === "hwpx");
    if (isHwpx) {
      return this.hasCustomWorkerClient || typeof Worker !== "undefined";
    }
    if (
      lowerName.endsWith(".hwp") ||
      lowerName.endsWith(".hml") ||
      lowerMime.includes("haansofthwp") ||
      lowerMime.includes("x-hwp") ||
      lowerMime.includes("haansofthml") ||
      isHmlXmlMagic(bytes)
    ) {
      return true;
    }
    if (lowerMime && lowerMime !== "application/octet-stream" && !lowerMime.includes("hwp")) {
      return false;
    }
    return isCfbfMagic(bytes) && sniffCfbfKind(bytes) === "hwp";
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const integrity = options.fontIntegrity && { ...options.fontIntegrity };
    const fontUrl = options.customFontUrl ?? null;
    return this.requests.open(
      options,
      this.workerClient,
      async (worker, check) => {
        worker.configureTimeouts?.({
          initTimeoutMs: options.hwpInitTimeoutMs,
          requestTimeoutMs: options.hwpRequestTimeoutMs,
        });
        const wasmBaseUrl = resolveSafeWasmBaseUrl(
          options.assetsPath ?? "/vellum-assets",
          options.allowedAssetOrigins,
        );
        await initDocumentWorker(worker, wasmBaseUrl, options);
        check();
        if (isStreamingRandomAccessSource(source)) {
          const slim = isZipBuffer(source.bytes)
            ? await buildSlimHwpxArchive(source.randomAccess)
            : await buildSlimHwpOle2(source.randomAccess);
          check();
          const info = await worker.open(slim.bytes, source.fileName, options.password);
          if (slim.warnings.length > 0) {
            info.warnings = [...(info.warnings ?? []), ...slim.warnings];
          }
          return info;
        }
        return worker.open(source.bytes, source.fileName, options.password);
      },
      (worker, info) => {
        const clamped = clampDocumentPages(info.pages, "HWP");
        if (clamped.warnings.length > 0) {
          info.pages = clamped.pages;
          info.warnings = [...(info.warnings ?? []), ...clamped.warnings];
        }
        this.fontScope?.release();
        this.fontScope = new FontScope();
        this.workerClient = worker;
        this.pages = info.pages;
        this.documentInfo = info;
        this.customFontUrl = fontUrl;
        this.fontIntegrity = integrity;
        this.disableBrowserFontSubstitution = Boolean(options.disableBrowserFontSubstitution);
        this.loaded = true;
      },
    );
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    this.ensureLoaded();
    const pageInfo = this.pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid HWP page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const generation = this.requests.generation;
    const current = () =>
      generation === this.requests.generation &&
      this.pages[pageIndex] === pageInfo &&
      !options.signal?.aborted;
    let svg = await this.workerClient.renderPageSvg(pageIndex);
    if (!current()) return;
    if (this.customFontUrl) {
      const families = extractSvgFontFamilies(svg);
      const loadedFonts = await this.fontLoader.loadFontsForDocument(
        families,
        this.customFontUrl,
        this.fontIntegrity,
        this.fontScope,
      );
      if (!current()) return;
      if (this.documentInfo) appendFontWarnings(this.documentInfo, loadedFonts.warnings);
      if (loadedFonts.loadedAssets.length || loadedFonts.familyMap.size) {
        svg = rewriteSvgWithWebFonts(
          svg,
          loadedFonts.familyMap,
          loadedFonts.loadedAssets,
          this.disableBrowserFontSubstitution,
        );
      }
    }
    await rasterizeSvgToCanvas(svg, canvas, pageInfo, options, current, (warning) => {
      if (!this.documentInfo || this.documentInfo.warnings?.includes(warning)) return;
      this.documentInfo.warnings = [...(this.documentInfo.warnings ?? []), warning];
    });
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    this.ensureLoaded();
    return this.workerClient.getPageText(pageIndex);
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    this.ensureLoaded();
    return this.workerClient.search(query, options);
  }

  async applyEdit(command: HwpEditOperation): Promise<HwpEditResult> {
    this.ensureLoaded();
    if (!this.workerClient.applyEdit) {
      throw new VellumError("PAGE_OPERATION_FAILED", "HWP worker does not support editing.");
    }
    const generation = this.requests.generation;
    const res = await this.workerClient.applyEdit(command);
    if (generation !== this.requests.generation) return res;
    // Sync adapter's page table with worker runtime after edits grow/shrink page count (#1121).
    if (res.pages && res.pages.length > 0) {
      this.pages = res.pages;
    } else if (res.pageCount > 0 && res.pageCount !== this.pages.length) {
      const ref = this.pages.at(-1) ?? { width: 595, height: 842, rotation: 0 as const };
      this.pages = Array.from({ length: res.pageCount }, (_, i) => {
        return this.pages[i] ?? { pageIndex: i, width: ref.width, height: ref.height, rotation: 0 };
      });
    }
    return res;
  }

  async exportDocument(options: HwpExportOptions): Promise<HwpExportResult> {
    this.ensureLoaded();
    if (!this.workerClient.exportDocument) {
      throw new VellumError("PAGE_OPERATION_FAILED", "HWP worker does not support export.");
    }
    return this.workerClient.exportDocument(options);
  }

  async exportToPdfBytes(): Promise<Uint8Array> {
    this.ensureLoaded();
    const pdfPages: { width: number; height: number; text: string }[] = [];
    const families = new Set<string>();
    for (const p of this.pages) {
      const content = await this.workerClient.getPageText(p.pageIndex);
      pdfPages.push({ width: p.width, height: p.height, text: content.fullText });
      if (!this.customFontUrl) continue;
      const svg = await this.workerClient.renderPageSvg(p.pageIndex);
      for (const family of extractSvgFontFamilies(svg)) families.add(family);
    }
    if (!this.customFontUrl) return convertHwpPagesToPdfBytes(pdfPages);
    const fonts = await this.fontLoader.loadFontsForDocument(
      families,
      this.customFontUrl,
      this.fontIntegrity,
      this.fontScope,
    );
    try {
      const names = new Set(fonts.loadedAssets.map((asset) => asset.entry.family));
      return convertHwpPagesToPdfBytes(pdfPages, [...names]);
    } finally {
      fonts.release?.();
    }
  }

  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    assertSaveEncryptionSupported(options);
    const res = await this.exportDocument({ format: "hwpx" });
    return res.bytes;
  }

  dispose(): void {
    this.loaded = false;
    this.pages = [];
    this.customFontUrl = null;
    this.fontScope?.release();
    this.fontScope = undefined;
    this.fontIntegrity = undefined;
    this.documentInfo = undefined;
    this.disableBrowserFontSubstitution = false;
    this.requests.dispose(this.workerClient);
  }

  private ensureLoaded(): void {
    if (!this.loaded) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "HWP document is not loaded.");
    }
  }
}
