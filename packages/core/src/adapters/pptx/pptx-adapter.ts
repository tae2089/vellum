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
  SearchMatch,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../../types.js";
import { initOfficeWasmOffThread, parsePptxOffThread } from "../../worker/office-worker-client.js";
import { AdapterLoad } from "../adapter-load.js";
import { buildOfficeSearchRegex, findPageTextMatches } from "../office-adapter.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { isZipBuffer } from "../office-zip.js";
import { buildPptxSlideLinks } from "./pptx-links.js";
import { buildPptxSlideSpans, renderPptxSlideToCanvas } from "./pptx-renderer.js";
import type { PptxParsedPresentation } from "./pptx-types.js";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

interface SlideTextState {
  spans: TextSpan[];
  fullText: string;
}

export class PptxDocumentAdapter implements DocumentAdapter {
  readonly id = "pptx";
  private readonly fontLoader: WebFontLoader;
  private pres: PptxParsedPresentation | null = null;
  private slideTexts: SlideTextState[] = [];
  private slideLinks: PageLink[][] = [];
  private bitmapCache = new OfficeBitmapCache();
  private mappedFont: string | undefined;
  private readonly loads = new AdapterLoad();

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".pptx") || lowerMime.startsWith(PPTX_MIME)) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    if (options.assetsPath) {
      void initOfficeWasmOffThread(`${options.assetsPath.replace(/\/+$/, "")}/wasm`);
    }
    const pres = await parsePptxOffThread(source.bytes, source.fileName);
    check();
    let mappedFont: string | undefined;
    if (options.customFontUrl) {
      const loaded = await this.fontLoader.loadFontsForDocument(
        ["sans-serif"],
        options.customFontUrl,
      );
      check();
      mappedFont = loaded.familyMap.get("sans-serif");
    }
    const slideTexts = pres.slides.map((slide) =>
      buildPptxSlideSpans(slide, pres.slideWidthPt, pres.slideHeightPt, mappedFont),
    );
    const slideLinks = pres.slides.map((slide) =>
      buildPptxSlideLinks(slide, pres.slideWidthPt, pres.slideHeightPt, mappedFont),
    );
    const info: DocumentInfo = {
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
      ...(pres.warnings?.length ? { warnings: pres.warnings } : {}),
    };
    check.commit(() => {
      this.bitmapCache.dispose();
      this.bitmapCache = new OfficeBitmapCache();
      this.pres = pres;
      this.slideTexts = slideTexts;
      this.slideLinks = slideLinks;
      this.mappedFont = mappedFont;
    });
    return info;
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

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    return this.slideLinks[pageIndex] ?? [];
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const regex = buildOfficeSearchRegex(query, options);
    if (!regex) return { query, matches: [] };
    const matches: SearchMatch[] = [];
    for (let i = 0; i < this.slideTexts.length; i++) {
      const state = this.slideTexts[i];
      if (!state) continue;
      matches.push(...findPageTextMatches(i, state.fullText, state.spans, regex));
    }
    return { query, matches };
  }

  dispose(): void {
    this.loads.invalidate();
    this.bitmapCache.dispose();
    this.bitmapCache = new OfficeBitmapCache();
    this.pres = null;
    this.slideTexts = [];
    this.slideLinks = [];
    this.mappedFont = undefined;
  }
}
