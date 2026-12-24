import type { Annotation } from "../../annotation-types.js";
import { VellumError } from "../../errors.js";
import { defaultWebFontLoader, type WebFontLoader } from "../../fonts/font-loader.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  NormalizedRect,
  PageLink,
  PageTextContent,
  RenderOptions,
  SearchMatch,
  SearchOptions,
  SearchResult,
} from "../../types.js";
import { isZipBuffer } from "../office-zip.js";
import { type DocxLayoutPage, layoutDocxDocument } from "./docx-layout.js";
import { parseDocxArchive } from "./docx-parser.js";
import { exportDocxLayoutToPdf } from "./docx-pdf-export.js";
import { renderDocxPageToCanvas } from "./docx-renderer.js";
import type { DocxParsedDocument } from "./docx-types.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildSearchRegex(query: string, options?: SearchOptions): RegExp | null {
  const source = options?.regex ? query : escapeRegExp(query);
  const pattern = options?.wholeWord ? `\\b(?:${source})\\b` : source;
  const flags = options?.caseSensitive ? "g" : "gi";
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

function collectDocxFontFamilies(parsed: DocxParsedDocument): Set<string> {
  const families = new Set<string>();
  const addRuns = (runs: Array<{ style: { fontFamily: string } }>) => {
    for (const run of runs) {
      const name = run.style.fontFamily.trim();
      if (name) families.add(name);
    }
  };
  for (const block of parsed.blocks) {
    if (block.kind === "paragraph") {
      addRuns(block.runs);
    } else if (block.kind === "table") {
      for (const row of block.rows) {
        for (const cell of row) {
          for (const para of cell.paragraphs) {
            addRuns(para.runs);
          }
        }
      }
    }
  }
  return families;
}

export class DocxDocumentAdapter implements DocumentAdapter {
  readonly id = "docx";
  private readonly fontLoader: WebFontLoader;
  private parsed: DocxParsedDocument | null = null;
  private pages: DocxLayoutPage[] = [];
  private commentAnnotations: Annotation[] = [];
  private fontFamilyMap = new Map<string, string>();
  private disableBrowserFontSubstitution = false;
  private readonly bitmapCache = new Map<string, ImageBitmap>();

  constructor(fontLoader: WebFontLoader = defaultWebFontLoader) {
    this.fontLoader = fontLoader;
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (lowerName.endsWith(".docx") || lowerMime.startsWith(DOCX_MIME)) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    const parsed = await parseDocxArchive(source.bytes, source.fileName);
    this.disableBrowserFontSubstitution = Boolean(options.disableBrowserFontSubstitution);
    if (options.customFontUrl) {
      const families = collectDocxFontFamilies(parsed);
      const loaded = await this.fontLoader.loadFontsForDocument(families, options.customFontUrl);
      this.fontFamilyMap = loaded.familyMap;
    }
    const { pages, outline } = layoutDocxDocument(parsed);
    this.parsed = parsed;
    this.pages = pages;
    this.commentAnnotations = parsed.comments.map((comment, idx) => ({
      id: `docx-comment-${comment.id}`,
      pageIndex: 0,
      rect: { x: 0.92, y: 0.08 + idx * 0.06, width: 0.04, height: 0.035 },
      color: { r: 245, g: 158, b: 11, a: 255 },
      author: comment.author,
      createdAt: null,
      kind: { type: "note", contents: comment.text },
    }));

    return {
      title: parsed.title,
      mimeType: DOCX_MIME,
      pageCount: pages.length,
      pages: pages.map((p) => ({
        pageIndex: p.pageIndex,
        width: p.width,
        height: p.height,
        rotation: 0,
      })),
      outline,
    };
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
    await renderDocxPageToCanvas(
      page,
      this.parsed,
      this.pages.length,
      canvas,
      options,
      this.bitmapCache,
      {
        familyMap: this.fontFamilyMap,
        disableBrowserFallback: this.disableBrowserFontSubstitution,
      },
    );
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

  async saveDocument(): Promise<Uint8Array> {
    if (!this.parsed) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "DOCX document is not loaded.");
    }
    return exportDocxLayoutToPdf(this.pages, this.parsed);
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const regex = buildSearchRegex(query, options);
    if (!regex) return { query, matches: [] };
    const matches: SearchMatch[] = [];
    for (const page of this.pages) {
      const rects: NormalizedRect[] = [];
      for (const span of page.spans) {
        regex.lastIndex = 0;
        if (regex.test(span.text)) {
          rects.push(span.rect);
        }
      }
      if (rects.length > 0) {
        matches.push({ pageIndex: page.pageIndex, rects });
      }
    }
    return { query, matches };
  }

  dispose(): void {
    for (const bitmap of this.bitmapCache.values()) {
      bitmap.close();
    }
    this.bitmapCache.clear();
    this.parsed = null;
    this.pages = [];
    this.commentAnnotations = [];
    this.fontFamilyMap = new Map();
    this.disableBrowserFontSubstitution = false;
  }
}
