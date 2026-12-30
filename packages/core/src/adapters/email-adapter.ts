import { graphemes } from "../graphemes.js";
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
import { sniffCfbfKind } from "./cfbf-reader.js";
import { attachmentBytes, attachmentLazyReaders } from "./email-body-parts.js";
import { measureEmailColumns } from "./email-pagination.js";
import {
  EMAIL_WARNINGS,
  type EmailDisplayOptions,
  isCfbfMsgMagic,
  type ParsedEmail,
  type ParsedEmailAttachment,
  paginateEmailWithStats,
  parseEmailBytes,
  parseEmailHeaders,
  sanitizeEmailHtml,
  stripHtmlToText,
  type WrappedEmailLine,
  wrapEmailLine,
} from "./email-parser.js";
import { parseEmlStream } from "./eml-stream.js";
import { parseMsgStream } from "./msg-stream.js";
import { buildOfficeSearchRegex, findPageTextMatches } from "./office-adapter.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";
import { registerSearchRects } from "./office-search-widths.js";

export type { EmailDisplayOptions, ParsedEmail, ParsedEmailAttachment };
export {
  EMAIL_WARNINGS,
  paginateEmailWithStats,
  parseEmailBytes,
  parseEmailHeaders,
  sanitizeEmailHtml,
  stripHtmlToText,
  wrapEmailLine,
};

/**
 * Options controlling email review display across rendered output, extracted text, and search.
 *
 * Example:
 * ```ts
 * // Show only total attachment count without hiding sender/recipient headers (#1247).
 * const adapter = new EmailDocumentAdapter({ showAttachmentCountOnly: true });
 * // Or combine independently with #920 address-header hiding:
 * const redacted = new EmailDocumentAdapter({
 *   hideAddressHeaders: true,
 *   showAttachmentCountOnly: true,
 * });
 * ```
 *
 * Scope: `showAttachmentCountOnly` only replaces the `Attachments:` header line with
 * `Attachments: <count>`. Filenames written inside the message body and the original
 * email bytes remain unchanged.
 */
export interface EmailAdapterOptions {
  hideAddressHeaders?: boolean;
  showAttachmentCountOnly?: boolean;
}

/** What the Attachments panel lists for a message; names are left out in count-only mode. */
export type EmailDocumentInfo = DocumentInfo & {
  mailAttachments?: {
    count: number;
    files: {
      fileName: string;
      mimeType: string;
      size: number;
      data?: Uint8Array;
      read?: () => Promise<Uint8Array | undefined>;
    }[];
  };
};

function listedAttachments(attachments: readonly ParsedEmailAttachment[], countOnly: boolean) {
  const files = countOnly
    ? []
    : attachments.map((attachment) => ({
        fileName: attachment.filename,
        mimeType: attachment.contentType,
        size: attachment.size,
        ...(attachmentBytes.has(attachment) ? { data: attachmentBytes.get(attachment) } : {}),
        ...(attachmentLazyReaders.has(attachment)
          ? { read: attachmentLazyReaders.get(attachment) }
          : {}),
      }));
  return { count: attachments.length, files };
}

const PAGE_W = 595;
const PAGE_H = 842;
const LINES_PER_PAGE = 42;
let measureCtx: CanvasRenderingContext2D | null | undefined;

function lineFont(monospace: boolean | undefined, isTitle: boolean): string {
  if (isTitle) return "700 13px system-ui, sans-serif";
  if (monospace) return "400 11px ui-monospace, Menlo, Consolas, monospace";
  return "400 11px system-ui, sans-serif";
}

const EMAIL_CONTENT_WIDTH = PAGE_W - 88;

function measureCanvasTextWidth(text: string, monospace: boolean | undefined, isTitle: boolean) {
  if (typeof document === "undefined") return undefined;
  if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return undefined;
  measureCtx.font = lineFont(monospace, isTitle);
  return measureCtx.measureText(text).width;
}

function measureLineWidthPx(
  text: string,
  monospace: boolean | undefined,
  isTitle: boolean,
): number {
  const narrowEm = monospace ? 0.6 : 0.56;
  return (
    measureCanvasTextWidth(text, monospace, isTitle) ??
    measureEmailColumns(text) * (isTitle ? 13 : 11) * narrowEm
  );
}

function emailGraphemeEdges(text: string, measurePrefix: (text: string) => number) {
  const left = [0];
  const right = [0];
  let end = 0;
  let width = 0;
  for (const cluster of graphemes(text)) {
    const next = end + cluster.length;
    const advance = Math.max(width, measurePrefix(text.slice(0, next)));
    for (let index = end + 1; index < next; index++) {
      left[index] = width;
      right[index] = advance;
    }
    left[next] = advance;
    right[next] = advance;
    end = next;
    width = advance;
  }
  return { left, right, width };
}

export class EmailDocumentAdapter implements DocumentAdapter {
  readonly id = "email";
  readonly supportsRandomAccess = true;
  private readonly loads = new AdapterLoad();
  private pageLines: WrappedEmailLine[][] = [];
  private hideAddressHeaders: boolean;
  private showAttachmentCountOnly: boolean;

  constructor(options?: EmailAdapterOptions) {
    this.hideAddressHeaders = Boolean(options?.hideAddressHeaders);
    this.showAttachmentCountOnly = Boolean(options?.showAttachmentCountOnly);
  }

  setHideAddressHeaders(hide: boolean): void {
    this.hideAddressHeaders = hide;
  }

  /** Toggle attachment count-only mode independently from `hideAddressHeaders` (#1247). */
  setShowAttachmentCountOnly(enabled: boolean): void {
    this.showAttachmentCountOnly = enabled;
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
    if (lowerMime && lowerMime !== "application/octet-stream") return false;
    return sniffCfbfKind(bytes) === "msg";
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const maxAttachmentBytes = options.maxDocumentBytes ?? 100 * 1024 * 1024;
    const email = isStreamingRandomAccessSource(source)
      ? isCfbfMsgMagic(source.bytes) || source.fileName.toLowerCase().endsWith(".msg")
        ? await parseMsgStream(source.randomAccess, source.fileName, { maxAttachmentBytes })
        : await parseEmlStream(source.randomAccess, source.fileName, { maxAttachmentBytes })
      : parseEmailBytes(source.bytes, source.fileName);
    check();
    const { pages: lines, truncated: pagesTruncated } = paginateEmailWithStats(
      email,
      LINES_PER_PAGE,
      {
        hideAddressHeaders: options.hideAddressHeaders ?? this.hideAddressHeaders,
        showAttachmentCountOnly: this.showAttachmentCountOnly,
      },
      (text, monospace, isTitle) =>
        (measureCanvasTextWidth(text, monospace, isTitle) ?? 0) <= EMAIL_CONTENT_WIDTH,
    );
    const warningSet = new Set(email.warnings ?? []);
    if (pagesTruncated) warningSet.add(EMAIL_WARNINGS.pagesTruncated);
    const warnings = warningSet.size > 0 ? [...warningSet] : undefined;
    const info: EmailDocumentInfo = {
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
      mailAttachments: listedAttachments(email.attachments, this.showAttachmentCountOnly),
      ...(warnings ? { warnings } : {}),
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
      const measure = (text: string) => measureLineWidthPx(text, line.monospace, isTitle);
      const lineW = Math.min(EMAIL_CONTENT_WIDTH, Math.max(1, measure(line.text)));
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
      let edges: ReturnType<typeof emailGraphemeEdges> | undefined;
      registerSearchRects(span.rect, (start, end, wholeSpan) => {
        if (wholeSpan) return [span.rect];
        edges ??= emailGraphemeEdges(line.text, measure);
        const left = edges.left[start];
        const right = edges.right[end];
        if (left === undefined || right === undefined || right <= left) return [];
        const scale = span.rect.width / edges.width;
        return [
          { ...span.rect, left: span.rect.left + left * scale, width: (right - left) * scale },
        ];
      });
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
      ctx.font = lineFont(line.monospace, idx === 0 && pageIndex === 0);
      ctx.fillText(line.text, 44, 48 + idx * 17);
    });
    ctx.restore();
  }

  dispose(): void {
    this.loads.invalidate();
    this.pageLines = [];
  }
}
