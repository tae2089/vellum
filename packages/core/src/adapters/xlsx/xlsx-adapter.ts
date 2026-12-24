import { VellumError } from "../../errors.js";
import { defaultWebFontLoader, type WebFontLoader } from "../../fonts/font-loader.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  NormalizedRect,
  PageTextContent,
  RenderOptions,
  SearchMatch,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../../types.js";
import { isZipBuffer } from "../office-zip.js";
import { parseXlsxArchive } from "./xlsx-parser.js";
import {
  buildXlsxPageSpans,
  computeXlsxGridLayout,
  renderXlsxSheetToCanvas,
  type XlsxGridLayout,
} from "./xlsx-renderer.js";
import type { XlsxSheet } from "./xlsx-types.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface SheetPageState {
  sheet: XlsxSheet;
  layout: XlsxGridLayout;
  spans: TextSpan[];
  fullText: string;
}

function buildSearchRegex(query: string, options?: SearchOptions): RegExp | null {
  const escaped = options?.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = options?.wholeWord ? `\\b(?:${escaped})\\b` : escaped;
  try {
    return new RegExp(pattern, options?.caseSensitive ? "g" : "gi");
  } catch {
    return null;
  }
}

export class XlsxDocumentAdapter implements DocumentAdapter {
  readonly id = "xlsx";
  private readonly fontLoader: WebFontLoader;
  private pages: SheetPageState[] = [];
  private mappedFont: string | undefined;

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".xlsx") || lowerMime.startsWith(XLSX_MIME)) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    const wb = await parseXlsxArchive(source.bytes, source.fileName);
    if (options.customFontUrl) {
      const loaded = await this.fontLoader.loadFontsForDocument(
        ["sans-serif"],
        options.customFontUrl,
      );
      this.mappedFont = loaded.familyMap.get("sans-serif");
    }

    this.pages = wb.sheets.map((sheet) => {
      const layout = computeXlsxGridLayout(sheet);
      const { spans, fullText } = buildXlsxPageSpans(sheet, layout);
      return { sheet, layout, spans, fullText };
    });

    return {
      title: wb.title,
      mimeType: XLSX_MIME,
      pageCount: this.pages.length,
      pages: this.pages.map((p, pageIndex) => ({
        pageIndex,
        width: p.layout.width,
        height: p.layout.height,
        rotation: 0,
      })),
      outline: this.pages.map((p, pageIndex) => ({
        title: p.sheet.name,
        pageIndex,
        children: [],
      })),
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
    const regex = buildSearchRegex(query, options);
    if (!regex) return { query, matches: [] };
    const matches: SearchMatch[] = [];
    for (let i = 0; i < this.pages.length; i++) {
      const page = this.pages[i];
      if (!page) continue;
      const rects: NormalizedRect[] = [];
      for (const span of page.spans) {
        regex.lastIndex = 0;
        if (regex.test(span.text)) rects.push(span.rect);
      }
      if (rects.length > 0) matches.push({ pageIndex: i, rects });
    }
    return { query, matches };
  }

  dispose(): void {
    this.pages = [];
    this.mappedFont = undefined;
  }
}
