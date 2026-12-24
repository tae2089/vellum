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
import { parsePptxArchive } from "./pptx-parser.js";
import { buildPptxSlideSpans, renderPptxSlideToCanvas } from "./pptx-renderer.js";
import type { PptxParsedPresentation } from "./pptx-types.js";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

interface SlideTextState {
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

export class PptxDocumentAdapter implements DocumentAdapter {
  readonly id = "pptx";
  private readonly fontLoader: WebFontLoader;
  private pres: PptxParsedPresentation | null = null;
  private slideTexts: SlideTextState[] = [];
  private readonly bitmapCache = new Map<string, ImageBitmap>();
  private mappedFont: string | undefined;

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".pptx") || lowerMime.startsWith(PPTX_MIME)) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    const pres = await parsePptxArchive(source.bytes, source.fileName);
    if (options.customFontUrl) {
      const loaded = await this.fontLoader.loadFontsForDocument(
        ["sans-serif"],
        options.customFontUrl,
      );
      this.mappedFont = loaded.familyMap.get("sans-serif");
    }
    this.pres = pres;
    this.slideTexts = pres.slides.map((slide) =>
      buildPptxSlideSpans(slide, pres.slideWidthPt, pres.slideHeightPt),
    );

    return {
      title: pres.title,
      mimeType: PPTX_MIME,
      pageCount: pres.slides.length,
      pages: pres.slides.map((_, pageIndex) => ({
        pageIndex,
        width: pres.slideWidthPt,
        height: pres.slideHeightPt,
        rotation: 0,
      })),
      outline: pres.slides.map((slide, pageIndex) => ({
        title: slide.title,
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
    const slide = this.pres?.slides[pageIndex];
    if (!slide || !this.pres) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PPTX slide index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    await renderPptxSlideToCanvas(
      slide,
      this.pres,
      canvas,
      options,
      this.bitmapCache,
      this.mappedFont,
    );
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const text = this.slideTexts[pageIndex];
    if (!text || !this.pres) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid PPTX slide index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    return {
      pageIndex,
      pageWidth: this.pres.slideWidthPt,
      pageHeight: this.pres.slideHeightPt,
      fullText: text.fullText,
      spans: text.spans,
    };
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const regex = buildSearchRegex(query, options);
    if (!regex) return { query, matches: [] };
    const matches: SearchMatch[] = [];
    for (let i = 0; i < this.slideTexts.length; i++) {
      const state = this.slideTexts[i];
      if (!state) continue;
      const rects: NormalizedRect[] = [];
      for (const span of state.spans) {
        regex.lastIndex = 0;
        if (regex.test(span.text)) rects.push(span.rect);
      }
      if (rects.length > 0) matches.push({ pageIndex: i, rects });
    }
    return { query, matches };
  }

  dispose(): void {
    for (const bmp of this.bitmapCache.values()) bmp.close();
    this.bitmapCache.clear();
    this.pres = null;
    this.slideTexts = [];
    this.mappedFont = undefined;
  }
}
