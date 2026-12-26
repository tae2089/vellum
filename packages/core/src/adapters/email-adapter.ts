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
import { AdapterLoad } from "./adapter-load.js";
import {
  isCfbfMsgMagic,
  type ParsedEmail,
  type ParsedEmailAttachment,
  paginateEmailWrappedLines,
  parseEmailBytes,
  stripHtmlToText,
  type WrappedEmailLine,
  wrapEmailLine,
} from "./email-parser.js";
import { buildOfficeSearchRegex, findPageTextMatches } from "./office-adapter.js";

export type { ParsedEmail, ParsedEmailAttachment };
export { parseEmailBytes, stripHtmlToText, wrapEmailLine };

const PAGE_W = 595;
const PAGE_H = 842;
const LINES_PER_PAGE = 42;
let measureCtx: CanvasRenderingContext2D | null | undefined;

function estimateLineWidthPx(text: string, isTitle: boolean): number {
  const fontSize = isTitle ? 13 : 11;
  const font = isTitle ? "700 13px system-ui, sans-serif" : "400 11px system-ui, sans-serif";
  if (typeof document !== "undefined") {
    if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d");
    if (measureCtx) {
      measureCtx.font = font;
      return Math.min(PAGE_W - 88, Math.max(1, measureCtx.measureText(text).width));
    }
  }
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 0xff ? fontSize * 0.95 : fontSize * 0.56;
  }
  return Math.min(PAGE_W - 88, Math.max(1, width));
}

export class EmailDocumentAdapter implements DocumentAdapter {
  readonly id = "email";
  private readonly loads = new AdapterLoad();
  private pageLines: WrappedEmailLine[][] = [];
  private hideAddressHeaders: boolean;

  constructor(options?: { hideAddressHeaders?: boolean }) {
    this.hideAddressHeaders = Boolean(options?.hideAddressHeaders);
  }

  setHideAddressHeaders(hide: boolean): void {
    this.hideAddressHeaders = hide;
  }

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

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const email = parseEmailBytes(source.bytes, source.fileName);
    const lines = paginateEmailWrappedLines(email, LINES_PER_PAGE, {
      hideAddressHeaders: options.hideAddressHeaders ?? this.hideAddressHeaders,
    });
    const info: DocumentInfo = {
      title: email.subject || source.fileName || "Email",
      mimeType:
        source.mimeType ||
        (email.format === "msg" ? "application/vnd.ms-outlook" : "message/rfc822"),
      pageCount: lines.length,
      pages: lines.map((_, idx) => ({
        pageIndex: idx,
        width: PAGE_W,
        height: PAGE_H,
        rotation: 0,
      })),
      outline: [],
      ...(email.warnings ? { warnings: email.warnings } : {}),
    };
    check.commit(() => {
      this.pageLines = lines;
    });
    return info;
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const lines = this.pageLines[pageIndex] ?? [];
    let cursor = 0;
    const parts: string[] = [];
    const spans = lines.map((line, idx) => {
      const sep = idx === 0 ? "" : line.joinBefore;
      if (sep) {
        parts.push(sep);
        cursor += sep.length;
      }
      const isTitle = idx === 0 && pageIndex === 0;
      const lineW = estimateLineWidthPx(line.text, isTitle);
      const span = {
        text: line.text,
        rect: {
          left: 44 / PAGE_W,
          top: (48 + idx * 17) / PAGE_H,
          width: lineW / PAGE_W,
          height: (isTitle ? 16 : 15) / PAGE_H,
        },
        fontSize: isTitle ? 13 : 11,
        charStart: cursor,
        charEnd: cursor + line.text.length,
      };
      parts.push(line.text);
      cursor += line.text.length;
      return span;
    });
    return {
      pageIndex,
      pageWidth: PAGE_W,
      pageHeight: PAGE_H,
      fullText: parts.join(""),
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
      ctx.fillText(line.text, 44, 48 + idx * 17);
    });
    ctx.restore();
  }

  dispose(): void {
    this.loads.invalidate();
    this.pageLines = [];
  }
}
