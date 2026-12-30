import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  NormalizedRect,
  PageTextContent,
  RenderOptions,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../types.js";
import { decodeXmlEntities } from "../xml-entities.js";
import { AdapterLoad } from "./adapter-load.js";
import { applyCanvasRenderSize, resolveCanvasRenderSize } from "./canvas-limits.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";
import { searchOfficePages } from "./office-search.js";
import {
  createZipReadBudget,
  isZipBuffer,
  listZipEntries,
  readZipEntryText,
} from "./office-zip.js";
import { indexZipCentralDirectory, readZipEntryFromSource } from "./office-zip-stream.js";
import { sniffZipDocumentKind } from "./zip-format-sniff.js";

export { buildOfficeSearchRegex, findPageTextMatches } from "./office-search.js";

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN_X = 48;
const MARGIN_Y = 56;
const BLOCKS_PER_PAGE = 28;

export type OfficeBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "tableRow"; cells: string[] };

export interface OfficePageModel {
  pageIndex: number;
  blocks: OfficeBlock[];
}

const HWPX_MIME = "application/haansofthwpx";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function extractTextTags(xml: string, tag: string): string {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  let result = "";
  for (const match of xml.matchAll(pattern)) {
    result += decodeXmlEntities(match[1] ?? "");
  }
  return result.trim();
}

function detectDocxHeadingLevel(paragraphXml: string): number | null {
  const styleMatch = /<w:pStyle[^>]*w:val="([^"]+)"/.exec(paragraphXml);
  if (!styleMatch) return null;
  const val = (styleMatch[1] ?? "").toLowerCase();
  if (val === "title") return 1;
  if (val === "subtitle") return 2;
  const heading = /^heading\s*(\d+)$/.exec(val);
  if (heading) {
    return Math.min(6, Math.max(1, Number.parseInt(heading[1] ?? "1", 10)));
  }
  return null;
}

function parseTableRows(
  tblXml: string,
  rowTag: string,
  cellTag: string,
  textTag: string,
): OfficeBlock[] {
  const blocks: OfficeBlock[] = [];
  const rowPattern = new RegExp(`<${rowTag}(?:\\s[^>]*)?>([\\s\\S]*?)</${rowTag}>`, "g");
  const cellPattern = new RegExp(`<${cellTag}(?:\\s[^>]*)?>([\\s\\S]*?)</${cellTag}>`, "g");
  for (const rowMatch of tblXml.matchAll(rowPattern)) {
    const cells: string[] = [];
    for (const cellMatch of (rowMatch[1] ?? "").matchAll(cellPattern)) {
      cells.push(extractTextTags(cellMatch[1] ?? "", textTag));
    }
    if (cells.some((c) => c.length > 0)) {
      blocks.push({ type: "tableRow", cells });
    }
  }
  return blocks;
}

function parseXmlBlocks(xml: string, format: "hwpx" | "docx"): OfficeBlock[] {
  const isDocx = format === "docx";
  const tblTag = isDocx ? "w:tbl" : "hp:tbl";
  const rowTag = isDocx ? "w:tr" : "hp:tr";
  const cellTag = isDocx ? "w:tc" : "hp:tc";
  const pTag = isDocx ? "w:p" : "hp:p";
  const tTag = isDocx ? "w:t" : "hp:t";

  const blocks: OfficeBlock[] = [];
  const tokenPattern = new RegExp(
    `<${tblTag}(?:\\s[^>]*)?>[\\s\\S]*?</${tblTag}>|<${pTag}(?:\\s[^>]*)?>[\\s\\S]*?</${pTag}>`,
    "g",
  );
  for (const match of xml.matchAll(tokenPattern)) {
    const chunk = match[0];
    if (chunk.startsWith(`<${tblTag}`)) {
      blocks.push(...parseTableRows(chunk, rowTag, cellTag, tTag));
      continue;
    }
    const text = extractTextTags(chunk, tTag);
    if (!text) continue;
    const headingLevel = isDocx ? detectDocxHeadingLevel(chunk) : null;
    if (headingLevel !== null) {
      blocks.push({ type: "heading", level: headingLevel, text });
    } else {
      blocks.push({ type: "paragraph", text });
    }
  }
  return blocks;
}

function paginateBlocks(blocks: OfficeBlock[]): OfficePageModel[] {
  if (blocks.length === 0) {
    return [{ pageIndex: 0, blocks: [] }];
  }
  const pages: OfficePageModel[] = [];
  for (let i = 0; i < blocks.length; i += BLOCKS_PER_PAGE) {
    pages.push({ pageIndex: pages.length, blocks: blocks.slice(i, i + BLOCKS_PER_PAGE) });
  }
  return pages;
}

function blockToText(block: OfficeBlock): string {
  return block.type === "tableRow" ? block.cells.join(" | ") : block.text;
}

export class OfficeDocumentAdapter implements DocumentAdapter {
  readonly id = "office";
  readonly supportsRandomAccess = true;
  private readonly loads = new AdapterLoad();
  private searchPolicy: EngineOptions["trustedTypesPolicy"];
  private pages: OfficePageModel[] = [];

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    const matchesExt = lowerName.endsWith(".hwpx") || lowerName.endsWith(".docx");
    const matchesMime =
      lowerMime.includes("hwpx") ||
      lowerMime.startsWith(HWPX_MIME) ||
      lowerMime.startsWith(DOCX_MIME);
    const genericZipMime =
      !lowerMime || lowerMime === "application/octet-stream" || lowerMime === "application/zip";
    const sniffed = genericZipMime ? sniffZipDocumentKind(bytes) : null;
    const matchesSniff = sniffed === "hwpx" || sniffed === "docx";
    return (matchesExt || matchesMime || matchesSniff) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const lowerName = source.fileName.toLowerCase();
    const lowerMime = source.mimeType.toLowerCase();
    const isHwpx =
      lowerName.endsWith(".hwpx") ||
      lowerMime.includes("hwpx") ||
      lowerMime.startsWith(HWPX_MIME) ||
      sniffZipDocumentKind(source.bytes) === "hwpx";
    const streaming = isStreamingRandomAccessSource(source);
    const entries = streaming
      ? await indexZipCentralDirectory(source.randomAccess)
      : listZipEntries(source.bytes);
    const targetEntries = isHwpx
      ? entries
          .filter((e) => /^Contents\/section\d+\.xml$/i.test(e.name))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      : entries.filter((e) => e.name.toLowerCase() === "word/document.xml");

    if (targetEntries.length === 0) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Missing expected XML content inside ${isHwpx ? "HWPX" : "DOCX"} archive.`,
      );
    }

    const blocks: OfficeBlock[] = [];
    const budget = createZipReadBudget();
    const decoder = new TextDecoder("utf-8");
    for (const entry of targetEntries) {
      const xml = streaming
        ? decoder.decode(await readZipEntryFromSource(source.randomAccess, entry, { budget }))
        : await readZipEntryText(source.bytes, entry, { budget });
      check();
      blocks.push(...parseXmlBlocks(xml, isHwpx ? "hwpx" : "docx"));
    }

    const pages = paginateBlocks(blocks);
    const info: DocumentInfo = {
      title: source.fileName || (isHwpx ? "HWPX Document" : "DOCX Document"),
      mimeType: isHwpx ? HWPX_MIME : DOCX_MIME,
      pageCount: pages.length,
      pages: pages.map((p) => ({
        pageIndex: p.pageIndex,
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT,
        rotation: 0,
      })),
      outline: [],
    };
    check.commit(() => {
      this.searchPolicy = options.trustedTypesPolicy;
      this.pages = pages;
    });
    return info;
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid office page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = options.rotation ?? 0;
    const renderSize = applyCanvasRenderSize(
      canvas,
      resolveCanvasRenderSize(PAGE_WIDTH, PAGE_HEIGHT, options.scale, dpr, rotation, "office"),
    );

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(renderSize.effectiveScale, renderSize.effectiveScale);
    ctx.translate(-PAGE_WIDTH / 2, -PAGE_HEIGHT / 2);
    ctx.textBaseline = "top";

    let y = MARGIN_Y;
    for (const block of page.blocks) {
      const text = blockToText(block);
      if (block.type === "heading") {
        const size = Math.max(13, 22 - (block.level - 1) * 2);
        ctx.font = `700 ${size}px sans-serif`;
        ctx.fillStyle = "#111827";
        ctx.fillText(text, MARGIN_X, y, PAGE_WIDTH - MARGIN_X * 2);
        y += size + 12;
      } else if (block.type === "tableRow") {
        ctx.font = "400 11px sans-serif";
        ctx.strokeStyle = "#d1d5db";
        ctx.strokeRect(MARGIN_X, y - 3, PAGE_WIDTH - MARGIN_X * 2, 22);
        ctx.fillStyle = "#1f2937";
        ctx.fillText(text, MARGIN_X + 6, y + 2, PAGE_WIDTH - MARGIN_X * 2 - 12);
        y += 24;
      } else {
        ctx.font = "400 12px sans-serif";
        ctx.fillStyle = "#1f2937";
        ctx.fillText(text, MARGIN_X, y, PAGE_WIDTH - MARGIN_X * 2);
        y += 22;
      }
    }
    ctx.restore();
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    const page = this.pages[pageIndex];
    if (!page) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid office page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    return this.pageText(page);
  }

  private pageText(page: OfficePageModel): PageTextContent {
    const { pageIndex } = page;
    const spans: TextSpan[] = [];
    const lines: string[] = [];
    let cursor = 0;
    let y = MARGIN_Y;

    for (const block of page.blocks) {
      const text = blockToText(block);
      const fontSize = block.type === "heading" ? Math.max(13, 22 - (block.level - 1) * 2) : 12;
      const rect: NormalizedRect = {
        left: MARGIN_X / PAGE_WIDTH,
        top: y / PAGE_HEIGHT,
        width: (PAGE_WIDTH - MARGIN_X * 2) / PAGE_WIDTH,
        height: (fontSize + 4) / PAGE_HEIGHT,
      };
      spans.push({ text, rect, fontSize, charStart: cursor, charEnd: cursor + text.length });
      lines.push(text);
      cursor += text.length + 1;
      y += block.type === "heading" ? fontSize + 12 : block.type === "tableRow" ? 24 : 22;
    }

    return {
      pageIndex,
      pageWidth: PAGE_WIDTH,
      pageHeight: PAGE_HEIGHT,
      fullText: lines.join("\n"),
      spans,
    };
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    return searchOfficePages(
      query,
      options,
      () => this.pages,
      (page) => this.pageText(page),
      this.searchPolicy,
    );
  }

  dispose(): void {
    this.loads.invalidate();
    this.searchPolicy = undefined;
    this.pages = [];
  }
}
