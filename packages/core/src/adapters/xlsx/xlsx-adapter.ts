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
import { parseXlsxOffThread } from "../../worker/office-worker-client.js";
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
import type { XlsxHiddenSummary, XlsxSheet } from "./xlsx-types.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface SheetPageState {
  sheet: XlsxSheet;
  layout: XlsxGridLayout;
  spans: TextSpan[];
  fullText: string;
}

export class XlsxDocumentAdapter implements DocumentAdapter {
  readonly id = "xlsx";
  private readonly fontLoader: WebFontLoader;
  private pages: SheetPageState[] = [];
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

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const epoch = ++this.loadEpoch;
    this.pages = [];
    this.mappedFont = undefined;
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
      const startPageIndex = nextPages.length;
      outline.push({ title: sheet.name, pageIndex: startPageIndex, children: [] });
      const totalRows = Math.max(1, sheet.rows);
      const cellBuckets = bucketXlsxCellsByPage(sheet, XLSX_MAX_ROWS_PER_PAGE);
      let sheetPageIdx = 0;
      for (let rowStart = 0; rowStart < totalRows; rowStart += XLSX_MAX_ROWS_PER_PAGE) {
        const rowEnd = Math.min(totalRows, rowStart + XLSX_MAX_ROWS_PER_PAGE);
        const layout = computeXlsxGridLayout(sheet, rowStart, rowEnd);
        const { spans, fullText } = buildXlsxPageSpans(
          sheet,
          layout,
          cellBuckets.get(sheetPageIdx) ?? [],
        );
        nextPages.push({ sheet, layout, spans, fullText });
        sheetPageIdx += 1;
      }
    }

    this.mappedFont = nextFont;
    this.pages = nextPages;
    this.hiddenSummary = wb.hiddenSummary;
    return {
      title: wb.title,
      mimeType: XLSX_MIME,
      pageCount: nextPages.length,
      pages: nextPages.map((p, pageIndex) => ({
        pageIndex,
        width: p.layout.width,
        height: p.layout.height,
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
    renderXlsxSheetToCanvas(page.sheet, page.layout, canvas, options, this.mappedFont);
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid XLSX sheet index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    return {
      pageIndex,
      pageWidth: page.layout.width,
      pageHeight: page.layout.height,
      fullText: page.fullText,
      spans: page.spans,
    };
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const regex = buildOfficeSearchRegex(query, options);
    if (!regex) return { query, matches: [] };
    const matches: SearchMatch[] = [];
    for (let i = 0; i < this.pages.length; i++) {
      const page = this.pages[i];
      if (!page) continue;
      matches.push(...findPageTextMatches(i, page.fullText, page.spans, regex));
    }
    return { query, matches };
  }

  dispose(): void {
    this.loadEpoch += 1;
    this.pages = [];
    this.mappedFont = undefined;
    this.hiddenSummary = { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 };
  }
}
