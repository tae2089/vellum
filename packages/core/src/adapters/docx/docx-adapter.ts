import type { Annotation } from "../../annotation-types.js";
import { appendFontWarnings } from "../../document-warnings.js";
import { VellumError } from "../../errors.js";
import { defaultWebFontLoader, type WebFontLoader } from "../../fonts/font-loader.js";
import { assertSaveEncryptionSupported } from "../../save-options.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  PageLink,
  PageTextContent,
  RenderOptions,
  SaveDocumentOptions,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../../types.js";
import { parseAndLayoutDocxOffThread } from "../../worker/office-worker-client.js";
import { clampDocumentPages } from "../canvas-limits.js";
import { OfficeBitmapCache } from "../office-bitmap-cache.js";
import { OfficeDocumentLoad } from "../office-document-load.js";
import { isStreamingRandomAccessSource, OfficeMediaLoader } from "../office-media-loader.js";
import { searchOfficePages } from "../office-search.js";
import { registerSearchRects, registerSearchWidths, runOffsets } from "../office-search-widths.js";
import { isZipBuffer } from "../office-zip.js";
import { buildXmlOnlyOfficeArchive, indexZipCentralDirectory } from "../office-zip-stream.js";
import { headerFooterWarnings, pageNumberFormatWarnings } from "./docx-header-footer.js";
import type { DocxLayoutPage } from "./docx-layout.js";
import { estimateTextWidth } from "./docx-metrics.js";
import { readCommentThreads, readCommentThreadsFromEntries } from "./docx-page/comment-threads.js";
import { isEastAsianBox } from "./docx-para/east-asian-layout.js";
import { eastAsianRunSearchRects } from "./docx-para/east-asian-search.js";
import { exportDocxLayoutToPdf } from "./docx-pdf-export.js";
import { renderDocxPageToCanvas } from "./docx-renderer.js";
import type { DocxParsedDocument, DocxRunStyle } from "./docx-types.js";

/** How a partial match of a span is boxed: rows of a turned or two-line run, else its width. */
function registerSpanSearch(span: TextSpan, style: DocxRunStyle, page: DocxLayoutPage) {
  if (isEastAsianBox(style))
    registerSearchRects(span.rect, (start, end) =>
      eastAsianRunSearchRects(span, style, page, start, end),
    );
  else
    registerSearchWidths(span.rect, () =>
      runOffsets(span.text, (ch) => estimateTextWidth(ch, style)),
    );
}

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function collectDocxFontFamilies(parsed: DocxParsedDocument): Set<string> {
  const families = new Set<string>();
  const addRuns = (runs: Array<{ style: { fontFamily: string } }>) => {
    for (const run of runs) {
      const name = run.style.fontFamily.trim();
      if (name) families.add(name);
    }
  };
  const blocks = [...parsed.blocks];
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      addRuns(block.runs);
    } else if (block.kind === "table") {
      for (const cell of block.rows.flat()) {
        for (const child of cell.nestedTables ?? []) blocks.push(child.table);
        for (const para of cell.paragraphs) addRuns(para.runs);
      }
    }
  }
  return families;
}

async function openDocxSource(source: LoadedDocumentSource, options: EngineOptions) {
  if (isStreamingRandomAccessSource(source)) {
    const cdEntries = await indexZipCentralDirectory(source.randomAccess);
    const archive = await buildXmlOnlyOfficeArchive(source.randomAccess, cdEntries);
    const loaded = await parseAndLayoutDocxOffThread(
      archive.xmlZipBytes,
      source.fileName,
      options,
      {
        deferMedia: true,
      },
    );
    return {
      ...loaded,
      cdEntries,
      mediaLoader: new OfficeMediaLoader(source.randomAccess, archive.mediaEntries),
    };
  }
  const loaded = await parseAndLayoutDocxOffThread(source.bytes, source.fileName, options);
  return { ...loaded, cdEntries: null, mediaLoader: undefined };
}

export class DocxDocumentAdapter implements DocumentAdapter {
  readonly id = "docx";
  readonly supportsRandomAccess = true;
  private readonly loads = new OfficeDocumentLoad();
  private searchPolicy: EngineOptions["trustedTypesPolicy"];
  private readonly fontLoader: WebFontLoader;
  private parsed: DocxParsedDocument | null = null;
  private pages: DocxLayoutPage[] = [];
  private commentAnnotations: Annotation[] = [];
  private fontFamilyMap = new Map<string, string>();
  private embeddedPdfFontBytes: Uint8Array | undefined;
  private disableBrowserFontSubstitution = false;
  private bitmapCache = new OfficeBitmapCache();
  private mediaLoader?: OfficeMediaLoader;
  private documentInfo?: DocumentInfo;

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
  }

  /** Reports which parser path (`"ts"` or `"wasm"`) produced the loaded document (#1181). */
  get parserPath(): "ts" | "wasm" | null {
    return this.parsed?.parserPath ?? null;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".docx") || lowerMime.startsWith(DOCX_MIME)) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const { check, commit, discard, scope } = this.loads.begin(options);
    try {
      const integrity = options.fontIntegrity && { ...options.fontIntegrity };
      const {
        parsed,
        pages,
        outline,
        cdEntries,
        mediaLoader: nextMediaLoader,
      } = await openDocxSource(source, options);
      check();
      for (const page of pages) {
        for (const span of page.spans) {
          const style = page.searchStyles?.get(span.rect);
          if (style) registerSpanSearch(span, style, page);
        }
        page.searchStyles?.clear();
      }
      let nextFontMap = new Map<string, string>();
      let nextEmbeddedFont: Uint8Array | undefined;
      let fontWarnings: string[] | undefined;
      if (options.customFontUrl) {
        const families = collectDocxFontFamilies(parsed);
        const loaded = await this.fontLoader.loadFontsForDocument(
          families,
          options.customFontUrl,
          integrity,
          scope,
        );
        check();
        fontWarnings = loaded.warnings;
        nextFontMap = loaded.familyMap;
        nextEmbeddedFont = loaded.loadedAssets.find(
          (a) => a.format === "truetype" || a.entry.file.toLowerCase().endsWith(".ttf"),
        )?.bytes;
      }
      const comments: Annotation[] = parsed.comments.map((comment, idx) => ({
        id: `docx-comment-${comment.id}`,
        pageIndex: 0,
        rect: { x: 0.92, y: 0.08 + idx * 0.06, width: 0.04, height: 0.035 },
        color: { r: 245, g: 158, b: 11, a: 255 },
        author: comment.author,
        createdAt: null,
        kind: { type: "note", contents: comment.text },
      }));

      if (cdEntries && source.randomAccess) {
        await readCommentThreadsFromEntries(source.randomAccess, cdEntries, comments);
      } else {
        await readCommentThreads(source.bytes, comments);
      }
      check();

      const clampedPages = clampDocumentPages(
        pages.map((p) => ({
          pageIndex: p.pageIndex,
          width: p.width,
          height: p.height,
          rotation: 0 as const,
          ...(p.pageSetup
            ? {
                margins: {
                  top: p.pageSetup.marginTop,
                  right: p.pageSetup.marginRight,
                  bottom: p.pageSetup.marginBottom,
                  left: p.pageSetup.marginLeft,
                },
              }
            : {}),
        })),
        "DOCX",
      );
      const mergedWarnings = [
        ...(parsed.warnings ?? []),
        ...pageNumberFormatWarnings(pages.map((p) => p.pageSetup)),
        ...headerFooterWarnings(pages.map((p) => p.pageSetup)),
        ...clampedPages.warnings,
      ];
      const info: DocumentInfo = {
        title: parsed.title,
        mimeType: DOCX_MIME,
        pageCount: pages.length,
        pages: clampedPages.pages,
        outline,
        ...(mergedWarnings.length ? { warnings: mergedWarnings } : {}),
        ...(parsed.parserPath ? { parserPath: parsed.parserPath } : {}),
      };
      appendFontWarnings(info, fontWarnings);
      // Keep the current document usable until the replacement is fully prepared.
      commit(() => {
        this.clearDocument();
        this.searchPolicy = options.trustedTypesPolicy;
        this.disableBrowserFontSubstitution = Boolean(options.disableBrowserFontSubstitution);
        this.fontFamilyMap = nextFontMap;
        this.embeddedPdfFontBytes = nextEmbeddedFont;
        this.parsed = parsed;
        this.pages = pages;
        this.commentAnnotations = comments;
        this.mediaLoader = nextMediaLoader;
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
    const page = this.pages[pageIndex];
    if (!page || !this.parsed) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid DOCX page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const draw = () =>
      renderDocxPageToCanvas(
        page,
        this.parsed as DocxParsedDocument,
        this.pages.length,
        canvas,
        options,
        this.bitmapCache,
        {
          familyMap: this.fontFamilyMap,
          disableBrowserFallback: this.disableBrowserFontSubstitution,
        },
        (warning) => this.recordWarning(warning),
      );
    if (this.mediaLoader) {
      await this.mediaLoader.withPageMedia(
        page.images.map((img) => img.mediaPath),
        this.parsed.media,
        this.bitmapCache,
        (warning) => this.recordWarning(warning),
        draw,
      );
    } else {
      await draw();
    }
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid DOCX page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    return {
      pageIndex,
      pageWidth: page.width,
      pageHeight: page.height,
      fullText: page.fullText,
      spans: page.spans,
    };
  }

  async getPageLinks(pageIndex: number): Promise<PageLink[]> {
    return this.pages[pageIndex]?.links ?? [];
  }

  async listAnnotations(): Promise<Annotation[]> {
    return [...this.commentAnnotations];
  }

  async saveDocument(options?: SaveDocumentOptions): Promise<Uint8Array> {
    assertSaveEncryptionSupported(options);
    if (!this.parsed) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "DOCX document is not loaded.");
    }
    const parsed = this.parsed;
    const runExport = async () =>
      exportDocxLayoutToPdf(
        this.pages,
        parsed,
        this.embeddedPdfFontBytes ? { fontBytes: this.embeddedPdfFontBytes } : undefined,
      );
    if (this.mediaLoader) {
      return this.mediaLoader.withPageMedia(
        this.pages.flatMap((p) => p.images.map((img) => img.mediaPath)),
        parsed.media,
        this.bitmapCache,
        undefined,
        runExport,
      );
    }
    return runExport();
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    return searchOfficePages(
      query,
      options,
      () => this.pages,
      (page) => page,
      this.searchPolicy,
    );
  }

  dispose(): void {
    this.loads.invalidate();
    this.clearDocument();
  }

  private recordWarning(warning: string): void {
    if (!this.documentInfo) return;
    if (!this.documentInfo.warnings?.includes(warning)) {
      this.documentInfo.warnings = [...(this.documentInfo.warnings ?? []), warning];
    }
  }

  private clearDocument(): void {
    this.searchPolicy = undefined;
    this.bitmapCache.dispose();
    this.bitmapCache = new OfficeBitmapCache();
    this.parsed = null;
    this.pages = [];
    this.commentAnnotations = [];
    this.fontFamilyMap = new Map();
    this.embeddedPdfFontBytes = undefined;
    this.disableBrowserFontSubstitution = false;
    this.mediaLoader = undefined;
    this.documentInfo = undefined;
  }
}
