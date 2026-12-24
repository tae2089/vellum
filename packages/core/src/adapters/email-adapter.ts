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
} from "../types.js";
import {
  isCfbfMsgMagic,
  type ParsedEmail,
  type ParsedEmailAttachment,
  paginateEmailLines,
  parseEmailBytes,
  stripHtmlToText,
  wrapEmailLine,
} from "./email-parser.js";
import { buildOfficeSearchRegex, findPageTextMatches } from "./office-adapter.js";

export type { ParsedEmail, ParsedEmailAttachment };
export { parseEmailBytes, stripHtmlToText, wrapEmailLine };

const PAGE_W = 595;
const PAGE_H = 842;
const LINES_PER_PAGE = 42;

export class EmailDocumentAdapter implements DocumentAdapter {
  readonly id = "email";
  private pageLines: string[][] = [];
  private info: DocumentInfo | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    if (
      lowerMime === "message/rfc822" ||
      lowerMime === "application/vnd.ms-outlook" ||
      lowerName.endsWith(".eml") ||
      lowerName.endsWith(".msg")
    ) {
      return true;
    }
    return isCfbfMsgMagic(bytes) && lowerName.endsWith(".msg");
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    const email = parseEmailBytes(source.bytes, source.fileName);
    this.pageLines = paginateEmailLines(email, LINES_PER_PAGE);
    this.info = {
      title: email.subject || source.fileName || "Email",
      mimeType:
        source.mimeType ||
        (email.format === "msg" ? "application/vnd.ms-outlook" : "message/rfc822"),
      pageCount: this.pageLines.length,
      pages: this.pageLines.map((_, idx) => ({
        pageIndex: idx,
        width: PAGE_W,
        height: PAGE_H,
        rotation: 0,
      })),
      outline: [],
    };
    return this.info;
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const lines = this.pageLines[pageIndex] ?? [];
    let cursor = 0;
    const spans = lines.map((text, idx) => {
      const span = {
        text,
        rect: {
          left: 44 / PAGE_W,
          top: (48 + idx * 17) / PAGE_H,
          width: 507 / PAGE_W,
          height: 15 / PAGE_H,
        },
        fontSize: 11,
        charStart: cursor,
        charEnd: cursor + text.length,
      };
      cursor += text.length + 1;
      return span;
    });
    return {
      pageIndex,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      fullText: lines.join("\n"),
      spans,
    };
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    const regex = buildOfficeSearchRegex(query, options);
    if (!regex) return { query, matches: [] };
    const matches: SearchMatch[] = [];
    for (let pageIndex = 0; pageIndex < this.pageLines.length; pageIndex++) {
      const content = await this.getPageText(pageIndex);
      matches.push(...findPageTextMatches(pageIndex, content.fullText, content.spans, regex));
    }
    return { query, matches };
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const lines = this.pageLines[pageIndex] ?? [];
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? PAGE_H : PAGE_W) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? PAGE_W : PAGE_H) * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
    ctx.translate(-PAGE_W / 2, -PAGE_H / 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.fillStyle = "#0f172a";
    ctx.textBaseline = "top";
    lines.forEach((line, idx) => {
      ctx.font =
        idx === 0 && pageIndex === 0
          ? "700 13px system-ui, sans-serif"
          : "400 11px system-ui, sans-serif";
      ctx.fillText(line, 44, 48 + idx * 17);
    });
    ctx.restore();
  }

  dispose(): void {
    this.pageLines = [];
    this.info = null;
  }
}
