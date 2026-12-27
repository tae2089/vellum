import type { Annotation } from "../../annotation-types.js";
import { appendFontWarnings } from "../../document-warnings.js";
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
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { OfficeDocumentLoad } from "../office-document-load.js";
import { searchOfficePages } from "../office-search.js";
import { isZipBuffer } from "../office-zip.js";
import { buildXlsxPageLinks } from "./xlsx-links.js";
import {
  buildXlsxPageSpans,
  computeXlsxGridLayout,
  renderXlsxSheetToCanvas,
  resolveXlsxCellRect,
  XLSX_MAX_ROWS_PER_PAGE,
  type XlsxGridLayout,
} from "./xlsx-renderer.js";
import {
  summarizeXlsxSheetsFormulaReview,
  type XlsxFormulaReviewSummary,
} from "./xlsx-share-summary.js";
import type { XlsxCell, XlsxHiddenSummary, XlsxSheet } from "./xlsx-types.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface SheetPageState {
  sheet: XlsxSheet;
  sheetIndex: number;
  rowStart: number;
  rowEnd: number;
  bucketCells: XlsxCell[];
  width: number;
  height: number;
  layout: XlsxGridLayout | null;
  spans: TextSpan[] | null;
  links: PageLink[] | null;
  fullText: string | null;
}

function computeSheetPageRanges(sheet: XlsxSheet): Array<[number, number]> {
  const totalRows = Math.max(1, sheet.rows);
  const areaStartRow = sheet.printArea ? Math.max(0, sheet.printArea.startRow) : 0;
  const areaEndRow = sheet.printArea ? Math.min(totalRows, sheet.printArea.endRow + 1) : totalRows;
  // Split sheets with print settings into readable ~40-row pages while preserving 400-row pagination for plain large sheets (#213, #1711).
  const hasPrintSettings = Boolean(sheet.printArea || sheet.manualRowBreaks?.length);
  const rowsPerPage = hasPrintSettings ? 40 : XLSX_MAX_ROWS_PER_PAGE;
  const breakSet = new Set(
    (sheet.manualRowBreaks ?? []).filter((b) => b > areaStartRow && b < areaEndRow),
  );
  const pageRanges: Array<[number, number]> = [];
  let cursor = areaStartRow;
  while (cursor < areaEndRow) {
    const autoEnd = Math.min(areaEndRow, cursor + rowsPerPage);
    let nextBreak = autoEnd;
    for (const brk of breakSet) {
      if (brk > cursor && brk < nextBreak) nextBreak = brk;
    }
    const end = Math.max(cursor + 1, nextBreak);
    pageRanges.push([cursor, end]);
    cursor = end;
  }
  return pageRanges.length > 0 ? pageRanges : [[0, totalRows]];
}

function buildSheetPages(sheet: XlsxSheet, sheetIndex: number): SheetPageState[] {
  const pages: SheetPageState[] = [];
  for (const [rowStart, rowEnd] of computeSheetPageRanges(sheet)) {
    const bucketCells = [...sheet.cells.values()]
      .filter((c) => c.row >= rowStart && c.row < rowEnd)
      .sort((a, b) => a.row - b.row || a.col - b.col);
    const layout = computeXlsxGridLayout(sheet, rowStart, rowEnd);
    pages.push({
      sheet,
      sheetIndex,
      rowStart,
      rowEnd,
      bucketCells,
      width: layout.width,
      height: layout.height,
      layout,
      spans: null,
      links: null,
      fullText: null,
    });
  }
  return pages;
}

export class XlsxDocumentAdapter implements DocumentAdapter {
  readonly id = "xlsx";
  private readonly fontLoader: WebFontLoader;
  private pages: SheetPageState[] = [];
  private sheetStartPages = new Map<number, number>();
  private media: Map<string, Uint8Array> | undefined;
  private bitmapCache = new OfficeBitmapCache();
  private mappedFont: string | undefined;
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

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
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
      page.layout = computeXlsxGridLayout(page.sheet, page.rowStart, page.rowEnd);
    }
    if (!page.spans || page.fullText === null) {
      const built = buildXlsxPageSpans(page.sheet, page.layout, page.bucketCells, page.sheetIndex);
      page.spans = built.spans;
      page.fullText = built.fullText;
    }
    if (!page.links) {
      const layout = page.layout;
      page.links = buildXlsxPageLinks(
        layout,
        page.bucketCells,
        pageIndex,
        this.sheetStartPages,
        (r, c, m) => resolveXlsxCellRect(layout, r, c, m),
      );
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
      const wb = await parseXlsxOffThread(source.bytes, source.fileName, options);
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
      const nextSheetStartPages = new Map<number, number>();
      for (let sIdx = 0; sIdx < wb.sheets.length; sIdx++) {
        const sheet = wb.sheets[sIdx];
        if (!sheet) continue;
        nextSheetStartPages.set(sIdx, nextPages.length);
        outline.push({ title: sheet.name, pageIndex: nextPages.length, children: [] });
        nextPages.push(...buildSheetPages(sheet, sIdx));
      }

      const info: DocumentInfo = {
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
      appendFontWarnings(info, fontWarnings);
      commit(() => {
        this.searchPolicy = options.trustedTypesPolicy;
        this.bitmapCache.dispose();
        this.bitmapCache = new OfficeBitmapCache();
        this.mappedFont = nextFont;
        this.pages = nextPages;
        this.sheetStartPages = nextSheetStartPages;
        this.media = wb.media;
        this.hiddenSummary = wb.hiddenSummary;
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
    const { layout } = this.ensurePageBuilt(page, pageIndex);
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
    const { layout, spans, fullText } = this.ensurePageBuilt(page, pageIndex);
    return {
      pageIndex,
      pageWidth: layout.width,
      pageHeight: layout.height,
      fullText,
      spans,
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
    this.pages = [];
    this.sheetStartPages.clear();
    this.mappedFont = undefined;
    this.hiddenSummary = { hiddenSheets: [], hiddenRowCount: 0, hiddenColCount: 0 };
  }
}
