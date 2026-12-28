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
import { parsePptxOffThread } from "../../worker/office-worker-client.js";
import { clampDocumentPages } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { OfficeDocumentLoad } from "../office-document-load.js";
import { searchOfficePages } from "../office-search.js";
import { isZipBuffer } from "../office-zip.js";
import { buildPptxSlideLinks } from "./pptx-links.js";
import { buildPptxSlideSpans, renderPptxSlideToCanvas } from "./pptx-renderer.js";
import { readPptxEmbeddedMedia } from "./pptx-shape/embedded-media.js";
import type { PptxParsedPresentation } from "./pptx-types.js";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** Adds to each page what it can play; nothing is read until asked (#3381). */
function withMedia(
  pages: DocumentInfo["pages"],
  pres: PptxParsedPresentation,
  source: { bytes?: Uint8Array },
): DocumentInfo["pages"] {
  return pages.map((page) => {
    const clips = pres.slides[page.pageIndex]?.embeddedMedia;
    if (!clips?.length) return page;
    const media = clips.map((clip) => ({
      id: clip.id,
      kind: clip.kind,
      mimeType: clip.mimeType,
      title: clip.title,
      ...(clip.rect ? { rect: clip.rect } : {}),
      load: async () => (source.bytes ? readPptxEmbeddedMedia(source.bytes, clip) : null),
    }));
    return { ...page, media };
  });
}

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
  private documentInfo?: DocumentInfo;
  private readonly loads = new OfficeDocumentLoad();
  /** The open file, for media read on demand; emptied when it closes. */
  private source: { bytes?: Uint8Array } = {};
  private searchPolicy: EngineOptions["trustedTypesPolicy"];

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".pptx") || lowerMime.startsWith(PPTX_MIME)) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const { check, commit, discard, scope } = this.loads.begin(options);
    try {
      const integrity = options.fontIntegrity && { ...options.fontIntegrity };
      const pres = await parsePptxOffThread(source.bytes, source.fileName, options);
      check();
      let mappedFont: string | undefined;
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
        mappedFont = loaded.familyMap.get("sans-serif");
      }
      const slideTexts = pres.slides.map((slide) =>
        buildPptxSlideSpans(slide, pres.slideWidthPt, pres.slideHeightPt, mappedFont),
      );
      const slideLinks = pres.slides.map((slide) =>
        buildPptxSlideLinks(slide, pres.slideWidthPt, pres.slideHeightPt, mappedFont),
      );
      const clampedPages = clampDocumentPages(
        pres.slides.map((_, pageIndex) => ({
          pageIndex,
          width: pres.slideWidthPt,
          height: pres.slideHeightPt,
          rotation: 0 as const,
        })),
        "PPTX",
      );
      const mergedWarnings = [...(pres.warnings ?? []), ...clampedPages.warnings];
      if (pres.slides.length === 0) mergedWarnings.push(documentWarnings.officeNoVisiblePages);
      const info: DocumentInfo = {
        title: pres.title,
        mimeType: PPTX_MIME,
        pageCount: pres.slides.length,
        pages: withMedia(clampedPages.pages, pres, this.source),
        outline: pres.slides.map((slide, pageIndex) => ({
          title: slide.title,
          pageIndex,
          children: [],
        })),
        ...(mergedWarnings.length ? { warnings: mergedWarnings } : {}),
      };
      appendFontWarnings(info, fontWarnings);
      commit(() => {
        this.source.bytes = source.bytes;
        this.searchPolicy = options.trustedTypesPolicy;
        this.bitmapCache.dispose();
        this.bitmapCache = new OfficeBitmapCache();
        this.pres = pres;
        this.slideTexts = slideTexts;
        this.slideLinks = slideLinks;
        this.mappedFont = mappedFont;
        this.documentInfo = info;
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
      (warning) => {
        if (!this.documentInfo || this.documentInfo.warnings?.includes(warning)) return;
        this.documentInfo.warnings = [...(this.documentInfo.warnings ?? []), warning];
      },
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

  async listAnnotations(): Promise<Annotation[]> {
    return this.pres?.slides.flatMap((slide) => slide.comments ?? []) ?? [];
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    return this.slideLinks[pageIndex] ?? [];
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    return searchOfficePages(
      query,
      options,
      () => this.slideTexts,
      (page) => page,
      this.searchPolicy,
    );
  }

  dispose(): void {
    this.loads.invalidate();
    this.searchPolicy = undefined;
    this.bitmapCache.dispose();
    this.bitmapCache = new OfficeBitmapCache();
    this.pres = null;
    this.slideTexts = [];
    this.slideLinks = [];
    this.mappedFont = undefined;
    this.documentInfo = undefined;
    this.source.bytes = undefined;
    this.source = {};
  }
}
