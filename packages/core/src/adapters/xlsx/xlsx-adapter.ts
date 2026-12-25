import { VellumError } from "../../errors.js";
import { defaultWebFontLoader, type WebFontLoader } from "../../fonts/font-loader.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageTextContent,
  RenderOptions,
  SearchMatch,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../../types.js";
import { initOfficeWasmOffThread, parseXlsxOffThread } from "../../worker/office-worker-client.js";
import { buildOfficeSearchRegex, findPageTextMatches } from "../office-adapter.js";
import { isZipBuffer } from "../office-zip.js";
import {
  bucketXlsxCellsByPage,
  buildXlsxPageSpans,
  computeXlsxGridLayout,
  renderXlsxSheetToCanvas,
  XLSX_MAX_ROWS_PER_PAGE,
  type XlsxGridLayout,
} from "./xlsx-renderer.js";
import type { XlsxCell, XlsxHiddenSummary, XlsxSheet } from "./xlsx-types.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface SheetPageState {
  sheet: XlsxSheet;
  rowStart: number;
  rowEnd: number;
  bucketCells: XlsxCell[];
  width: number;
  height: number;
  layout: XlsxGridLayout | null;
  spans: TextSpan[] | null;
  fullText: string | null;
}

export class XlsxDocumentAdapter implements DocumentAdapter {
  readonly id = "xlsx";
  private readonly fontLoader: WebFontLoader;
  private pages: SheetPageState[] = [];
  private media: Map<string, Uint8Array> | undefined;
  private readonly bitmapCache = new Map<string, ImageBitmap | null>();
  private mappedFont: string | undefined;
  private hiddenSummary: XlsxHiddenSummary = {
    hiddenSheets: [],
    hiddenRowCount: 0,
    hiddenColCount: 0,
  };
  private loadEpoch = 0;

  getHiddenContentSummary(): XlsxHiddenSummary {
    return {
      hiddenSheets: [...this.hiddenSummary.hiddenSheets],
      hiddenRowCount: this.hiddenSummary.hiddenRowCount,
      hiddenColCount: this.hiddenSummary.hiddenColCount,
    };
  }

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".xlsx") || lowerMime.startsWith(XLSX_MIME)) && isZipBuffer(bytes);
  }

  private ensurePageBuilt(page: SheetPageState): {
    layout: XlsxGridLayout;
    spans: TextSpan[];
    fullText: string;
  } {
    if (!page.layout) {
      page.layout = computeXlsxGridLayout(page.sheet, page.rowStart, page.rowEnd);
    }
    if (!page.spans || page.fullText === null) {
      const built = buildXlsxPageSpans(page.sheet, page.layout, page.bucketCells);
      page.spans = built.spans;
      page.fullText = built.fullText;
    }
    return { layout: page.layout, spans: page.spans, fullText: page.fullText };
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const epoch = ++this.loadEpoch;
    if (options.assetsPath) {
      void initOfficeWasmOffThread(`${options.assetsPath.replace(/\/+$/, "")}/wasm`);
    }
    const wb = await parseXlsxOffThread(source.bytes, source.fileName);
    if (epoch !== this.loadEpoch) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "XLSX load was superseded.");
    }
    let nextFont: string | undefined;
    if (options.customFontUrl) {
      const loaded = await this.fontLoader.loadFontsForDocument(
        ["sans-serif"],
        options.customFontUrl,
      );
      if (epoch !== this.loadEpoch) {
        throw new VellumError("DOCUMENT_OPEN_FAILED", "XLSX load was superseded.");
      }
      nextFont = loaded.familyMap.get("sans-serif");
    }

    const outline: DocumentInfo["outline"] = [];
    const nextPages: SheetPageState[] = [];
    for (const sheet of wb.sheets) {
      outline.push({ title: sheet.name, pageIndex: nextPages.length, children: [] });
      const totalRows = Math.max(1, sheet.rows);
      const cellBuckets = bucketXlsxCellsByPage(sheet, XLSX_MAX_ROWS_PER_PAGE);
      let sheetPageIdx = 0;
      for (let rowStart = 0; rowStart < totalRows; rowStart += XLSX_MAX_ROWS_PER_PAGE) {
        const rowEnd = Math.min(totalRows, rowStart + XLSX_MAX_ROWS_PER_PAGE);
        const bucketCells = cellBuckets.get(sheetPageIdx) ?? [];
        const layout = computeXlsxGridLayout(sheet, rowStart, rowEnd);
        nextPages.push({
          sheet,
          rowStart,
          rowEnd,
          bucketCells,
          width: layout.width,
          height: layout.height,
          layout,
          spans: null,
          fullText: null,
        });
        sheetPageIdx += 1;
      }
    }

    this.mappedFont = nextFont;
    this.pages = nextPages;
    this.media = wb.media;
    this.hiddenSummary = wb.hiddenSummary;
    return {
      title: wb.title,
      mimeType: XLSX_MIME,
      pageCount: nextPages.length,
      pages: nextPages.map((p, pageIndex) => ({
        pageIndex,
        width: p.width,
        height: p.height,
        rotation: 0,
      })),
      outline,
      ...(wb.warnings?.length ? { warnings: wb.warnings } : {}),
    };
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
    const { layout } = this.ensurePageBuilt(page);
    await renderXlsxSheetToCanvas(
      page.sheet,
      layout,
      canvas,
      options,
      this.mappedFont,
      this.media,
      this.bitmapCache,
    );
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid XLSX sheet index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const { layout, spans, fullText } = this.ensurePageBuilt(page);
    return {
      pageIndex,
      pageWidth: layout.width,
      pageHeight: layout.height,
      fullText,
      spans,
    };
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const regex = buildOfficeSearchRegex(query, options);
    if (!regex) return { query, matches: [] };
    const matches: SearchMatch[] = [];
    for (let i = 0; i < this.pages.length; i++) {
      const page = this.pages[i];
      if (!page) continue;
      const { fullText, spans } = this.ensurePageBuilt(page);
      matches.push(...findPageTextMatches(i, fullText, spans, regex));
    }
    return { query, matches };
  }

  dispose(): void {
    this.loadEpoch += 1;
    for (const bmp of this.bitmapCache.values()) bmp?.close();
    this.bitmapCache.clear();
    this.media = undefined;
    this.pages = [];
    this.mappedFont = undefined;
    this.hiddenSummary = { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 };
  }
}
