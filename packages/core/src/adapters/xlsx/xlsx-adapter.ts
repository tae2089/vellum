import type { Annotation } from "../../annotation-types.js";
import { appendFontWarnings, documentWarnings } from "../../document-warnings.js";
import { VellumError } from "../../errors.js";
import { defaultWebFontLoader, type WebFontLoader } from "../../fonts/font-loader.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageLink,
  PageTextContent,
  RenderOptions,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../../types.js";
import { parseXlsxOffThread } from "../../worker/office-worker-client.js";
import { clampDocumentPages } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { OfficeDocumentLoad } from "../office-document-load.js";
import { isStreamingRandomAccessSource, OfficeMediaLoader } from "../office-media-loader.js";
import { searchOfficePages } from "../office-search.js";
import { isZipBuffer } from "../office-zip.js";
import { buildXmlOnlyOfficeArchive, indexZipCentralDirectory } from "../office-zip-stream.js";
import {
  createXlsxLayoutBudget,
  type XlsxLayoutLimitOptions,
  type XlsxLayoutStats,
} from "./xlsx-caps.js";
import { appendDrawingLinks } from "./xlsx-overlays.js";
import { applyXlsxFrozenPanePages } from "./xlsx-page/frozen-pane.js";
import { paginateXlsxForPrint, type XlsxPaperPage } from "./xlsx-page/print-pagination.js";
import { buildSheetPages, type SheetPageState } from "./xlsx-page/sheet-pages.js";
import { xlsxViewerFontStack } from "./xlsx-page/viewer-font-stack.js";
import { buildXlsxPageLinks } from "./xlsx-page-links.js";
import {
  buildXlsxPageSpans,
  computeXlsxGridLayout,
  renderXlsxSheetToCanvas,
  resolveXlsxCellRect,
  type XlsxGridLayout,
} from "./xlsx-renderer.js";
import {
  summarizeXlsxSheetsFormulaReview,
  type XlsxFormulaReviewSummary,
} from "./xlsx-share-summary.js";
import { collectXlsxSheetMediaPaths } from "./xlsx-stream-media.js";
import { xlsxSelectionSpans } from "./xlsx-text-search.js";
import type { XlsxHiddenSummary, XlsxSheet } from "./xlsx-types.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export class XlsxDocumentAdapter implements DocumentAdapter {
  readonly id = "xlsx";
  readonly supportsRandomAccess = true;
  private readonly fontLoader: WebFontLoader;
  private readonly layoutLimits?: XlsxLayoutLimitOptions;
  private lastLayoutStats: XlsxLayoutStats = {
    totalPages: 0,
    layoutWork: 0,
    columnLayoutComputes: 0,
    hiddenRangeProbes: 0,
  };
  private pages: SheetPageState[] = [];
  private paperPages: XlsxPaperPage[] = [];
  private media: Map<string, Uint8Array> | undefined;
  private mediaLoader?: OfficeMediaLoader;
  private bitmapCache = new OfficeBitmapCache();
  private mappedFont: string | undefined;
  private documentInfo?: DocumentInfo;
  private hiddenSummary: XlsxHiddenSummary = {
    hiddenSheets: [],
    hiddenRowCount: 0,
    hiddenColCount: 0,
  };
  private readonly loads = new OfficeDocumentLoad();
  private searchPolicy: EngineOptions["trustedTypesPolicy"];

  getHiddenContentSummary(): XlsxHiddenSummary {
    return {
      hiddenSheets: [...this.hiddenSummary.hiddenSheets],
      hiddenRowCount: this.hiddenSummary.hiddenRowCount,
      hiddenColCount: this.hiddenSummary.hiddenColCount,
    };
  }

  /** Returns a privacy-safe formula vs. cached-result summary without raw formulas, values, or sheet names (#1129). */
  getFormulaReviewSummary(): XlsxFormulaReviewSummary {
    const sheets: XlsxSheet[] = [];
    const seen = new Set<number>();
    for (const page of this.pages) {
      if (seen.has(page.sheetIndex)) continue;
      seen.add(page.sheetIndex);
      sheets.push(page.sheet);
    }
    return summarizeXlsxSheetsFormulaReview(sheets);
  }

  getLastLayoutStats(): XlsxLayoutStats {
    return { ...this.lastLayoutStats };
  }

  constructor(
    fontLoader: WebFontLoader = defaultWebFontLoader,
    layoutLimits?: XlsxLayoutLimitOptions,
  ) {
    this.fontLoader = fontLoader;
    this.layoutLimits = layoutLimits;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".xlsx") || lowerMime.startsWith(XLSX_MIME)) && isZipBuffer(bytes);
  }

  private ensurePageBuilt(
    page: SheetPageState,
    pageIndex: number,
  ): {
    layout: XlsxGridLayout;
    spans: TextSpan[];
    links: PageLink[];
    fullText: string;
  } {
    if (!page.layout) {
      page.layout = computeXlsxGridLayout(
        page.sheet,
        page.rowStart,
        page.rowEnd,
        page.colLayout,
        page.bucketCells,
        undefined,
        undefined,
        xlsxViewerFontStack(this.mappedFont),
      );
    }
    if (!page.spans || page.fullText === null) {
      const { sheet, layout, bucketCells, sheetIndex } = page;
      const built = buildXlsxPageSpans(sheet, layout, bucketCells, sheetIndex, this.mappedFont);
      page.spans = built.spans;
      page.fullText = built.fullText;
    }
    if (!page.links) {
      const layout = page.layout;
      page.links = buildXlsxPageLinks(layout, page.bucketCells, pageIndex, this.pages);
      appendDrawingLinks(page.links, page.sheet, layout, pageIndex);
    }
    return {
      layout: page.layout,
      spans: page.spans,
      links: page.links,
      fullText: page.fullText,
    };
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const { check, commit, discard, scope } = this.loads.begin(options);
    try {
      const integrity = options.fontIntegrity && { ...options.fontIntegrity };
      const streaming = isStreamingRandomAccessSource(source);
      const archive = streaming
        ? await buildXmlOnlyOfficeArchive(
            source.randomAccess,
            await indexZipCentralDirectory(source.randomAccess),
          )
        : null;
      check();
      const wb = archive
        ? await parseXlsxOffThread(archive.xmlZipBytes, source.fileName, options, {
            deferMedia: true,
          })
        : await parseXlsxOffThread(source.bytes, source.fileName, options);
      const nextMediaLoader =
        streaming && archive
          ? new OfficeMediaLoader(source.randomAccess, archive.mediaEntries)
          : undefined;
      if (streaming && !wb.media) wb.media = new Map();
      check();
      let nextFont: string | undefined;
      let fontWarnings: string[] | undefined;
      if (options.customFontUrl) {
        const loaded = await this.fontLoader.loadFontsForDocument(
          ["sans-serif"],
          options.customFontUrl,
          integrity,
          scope,
        );
        check();
        fontWarnings = loaded.warnings;
        nextFont = loaded.familyMap.get("sans-serif");
      }

      const outline: DocumentInfo["outline"] = [];
      const nextPages: SheetPageState[] = [];
      const mergedWarnings = [...(wb.warnings ?? [])];
      const layoutBudget = createXlsxLayoutBudget(this.layoutLimits);
      const fontStack = xlsxViewerFontStack(nextFont);
      for (let sIdx = 0; sIdx < wb.sheets.length; sIdx++) {
        const sheet = wb.sheets[sIdx];
        if (!sheet) continue;
        const pages = buildSheetPages(sheet, sIdx, layoutBudget, fontStack, mergedWarnings);
        if (pages.length)
          outline.push({ title: sheet.name, pageIndex: nextPages.length, children: [] });
        nextPages.push(...pages);
      }

      const clamped = clampDocumentPages(
        nextPages.map((p, pageIndex) => ({
          pageIndex,
          width: p.width,
          height: p.height,
          rotation: 0 as const,
        })),
        "XLSX",
      );
      const paperPages = paginateXlsxForPrint(nextPages, source.fileName);
      mergedWarnings.push(...clamped.warnings);
      applyXlsxFrozenPanePages(nextPages, clamped.pages, mergedWarnings);
      if (nextPages.length === 0) mergedWarnings.push(documentWarnings.officeNoVisiblePages);
      const info: DocumentInfo = {
        title: wb.title,
        mimeType: XLSX_MIME,
        pageCount: nextPages.length,
        pages: clamped.pages,
        printPages: paperPages.map(({ info }) => info),
        outline,
        ...(mergedWarnings.length ? { warnings: mergedWarnings } : {}),
      };
      appendFontWarnings(info, fontWarnings);
      commit(() => {
        this.searchPolicy = options.trustedTypesPolicy;
        this.bitmapCache.dispose();
        this.bitmapCache = new OfficeBitmapCache();
        this.mappedFont = nextFont;
        this.pages = nextPages;
        this.paperPages = paperPages;
        this.media = wb.media;
        this.mediaLoader = nextMediaLoader;
        this.hiddenSummary = wb.hiddenSummary;
        this.documentInfo = info;
        this.lastLayoutStats = {
          totalPages: layoutBudget.totalPages,
          layoutWork: layoutBudget.layoutWork,
          columnLayoutComputes: layoutBudget.columnLayoutComputes,
          hiddenRangeProbes: layoutBudget.hiddenRangeProbes,
        };
      });
      return info;
    } catch (error) {
      discard();
      throw error;
    }
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid XLSX sheet index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const printIndex = options.print?.printPageIndex;
    const paperPage = printIndex === undefined ? undefined : this.paperPages[printIndex];
    if (printIndex !== undefined && paperPage?.info.sourcePageIndex !== pageIndex) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid XLSX print page: ${printIndex}`, {
        details: { pageIndex, printIndex },
      });
    }
    const layout = page.layout ?? this.ensurePageBuilt(page, pageIndex).layout;
    const recordWarning = (w: string) => {
      if (this.documentInfo && !this.documentInfo.warnings?.includes(w)) {
        this.documentInfo.warnings = [...(this.documentInfo.warnings ?? []), w];
      }
    };
    const draw = () =>
      renderXlsxSheetToCanvas(
        page.sheet,
        layout,
        canvas,
        options,
        this.mappedFont,
        this.media,
        this.bitmapCache,
        recordWarning,
        paperPage?.paper,
      );
    if (this.mediaLoader) {
      if (!this.media) this.media = new Map();
      await this.mediaLoader.withPageMedia(
        collectXlsxSheetMediaPaths(page.sheet),
        this.media,
        this.bitmapCache,
        recordWarning,
        draw,
      );
    } else {
      await draw();
    }
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid XLSX sheet index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const { layout, spans, fullText } = this.ensurePageBuilt(page, pageIndex);
    page.selectionSpans ??= xlsxSelectionSpans(spans);
    return {
      pageIndex,
      pageWidth: layout.width,
      pageHeight: layout.height,
      fullText,
      spans,
      selectionSpans: page.selectionSpans,
    };
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    const page = this.pages[pageIndex];
    if (!page) return [];
    return this.ensurePageBuilt(page, pageIndex).links;
  }

  async listAnnotations(): Promise<Annotation[]> {
    const out: Annotation[] = [];
    for (let i = 0; i < this.pages.length; i++) {
      const page = this.pages[i];
      if (!page) continue;
      const { layout } = this.ensurePageBuilt(page, i);
      for (const cell of page.bucketCells) {
        if (!cell.comment) continue;
        const rect = resolveXlsxCellRect(
          layout,
          cell.row,
          cell.col,
          layout.mergeByOrigin.get(`${cell.row}:${cell.col}`),
        );
        out.push({
          id: `xlsx-comment-${i}-${cell.ref}`,
          pageIndex: i,
          source: "xlsx-comment",
          rect: {
            x: rect.x / layout.width,
            y: rect.y / layout.height,
            width: Math.max(0.01, rect.w / layout.width),
            height: Math.max(0.01, rect.h / layout.height),
          },
          color: { r: 220, g: 38, b: 38, a: 255 },
          author: cell.comment.author,
          createdAt: null,
          kind: { type: "note", contents: cell.comment.text },
        });
      }
    }
    return out;
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    return searchOfficePages(
      query,
      options,
      () => this.pages,
      (page, i) => this.ensurePageBuilt(page, i),
      this.searchPolicy,
    );
  }

  dispose(): void {
    this.loads.invalidate();
    this.searchPolicy = undefined;
    this.bitmapCache.dispose();
    this.bitmapCache = new OfficeBitmapCache();
    this.media = undefined;
    this.mediaLoader = undefined;
    this.pages = [];
    this.paperPages = [];
    this.mappedFont = undefined;
    this.documentInfo = undefined;
    this.hiddenSummary = { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 };
  }
}
