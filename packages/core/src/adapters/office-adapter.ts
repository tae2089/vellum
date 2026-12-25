import { VellumError } from "../errors.js";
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
} from "../types.js";
import {
  createZipReadBudget,
  isZipBuffer,
  listZipEntries,
  readZipEntryText,
} from "./office-zip.js";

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

function decodeEntities(raw: string): string {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replaceAll("&amp;", "&");
}

function extractTextTags(xml: string, tag: string): string {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  let result = "";
  for (const match of xml.matchAll(pattern)) {
    result += decodeEntities(match[1] ?? "");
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildOfficeSearchRegex(query: string, options?: SearchOptions): RegExp | null {
  if (!query) return null;
  const source = options?.regex ? query : escapeRegExp(query);
  const pattern = options?.wholeWord
    ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`
    : source;
  const flags = `${options?.caseSensitive ? "" : "i"}gum`;
  try {
    return new RegExp(pattern, flags);
  } catch (err) {
    if (options?.regex) {
      throw new VellumError("UNKNOWN", `Invalid regex "${query}": ${String(err)}`, { cause: err });
    }
    if (!options?.wholeWord) {
      try {
        return new RegExp(pattern, options?.caseSensitive ? "gm" : "gim");
      } catch {
        return null;
      }
    }
    return null;
  }
}

function computeMatchSpanRect(
  span: TextSpan,
  matchStart: number,
  matchEnd: number,
): NormalizedRect {
  const localStart = Math.max(0, matchStart - span.charStart);
  const localEnd = Math.min(span.text.length, matchEnd - span.charStart);
  if (localStart === 0 && localEnd === span.text.length) {
    return span.rect;
  }
  const len = Math.max(1, span.text.length);
  return {
    left: span.rect.left + (span.rect.width * localStart) / len,
    top: span.rect.top,
    width: Math.max(0.002, (span.rect.width * (localEnd - localStart)) / len),
    height: span.rect.height,
  };
}

function advanceRegexPastEmptyMatch(fullText: string, regex: RegExp, matchStart: number): boolean {
  if (matchStart >= fullText.length) return false;
  const cp = fullText.codePointAt(matchStart);
  regex.lastIndex = matchStart + (cp !== undefined && cp > 0xffff ? 2 : 1);
  return true;
}

export function findPageTextMatches(
  pageIndex: number,
  fullText: string,
  spans: TextSpan[],
  regex: RegExp,
): SearchMatch[] {
  const matches: SearchMatch[] = [];
  regex.lastIndex = 0;
  let m = regex.exec(fullText);
  while (m !== null) {
    const matchStart = m.index;
    const matchEnd = matchStart + m[0].length;
    if (m[0].length === 0) {
      if (!advanceRegexPastEmptyMatch(fullText, regex, matchStart)) break;
    } else {
      const rects = spans
        .filter((span) => span.charStart < matchEnd && span.charEnd > matchStart)
        .map((span) => computeMatchSpanRect(span, matchStart, matchEnd));
      if (rects.length > 0) matches.push({ pageIndex, rects });
    }
    m = regex.exec(fullText);
  }
  return matches;
}

export class OfficeDocumentAdapter implements DocumentAdapter {
  readonly id = "office";
  private pages: OfficePageModel[] = [];
  private info: DocumentInfo | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    const matchesExt = lowerName.endsWith(".hwpx") || lowerName.endsWith(".docx");
    const matchesMime =
      lowerMime.includes("hwpx") ||
      lowerMime.startsWith(HWPX_MIME) ||
      lowerMime.startsWith(DOCX_MIME);
    return (matchesExt || matchesMime) && isZipBuffer(bytes);
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.dispose();
    const lowerName = source.fileName.toLowerCase();
    const isHwpx =
      lowerName.endsWith(".hwpx") ||
      source.mimeType.toLowerCase().includes("hwpx") ||
      source.mimeType.toLowerCase().startsWith(HWPX_MIME);
    const entries = listZipEntries(source.bytes);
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
    for (const entry of targetEntries) {
      const xml = await readZipEntryText(source.bytes, entry, { budget });
      blocks.push(...parseXmlBlocks(xml, isHwpx ? "hwpx" : "docx"));
    }

    this.pages = paginateBlocks(blocks);
    this.info = {
      title: source.fileName || (isHwpx ? "HWPX Document" : "DOCX Document"),
      mimeType: isHwpx ? HWPX_MIME : DOCX_MIME,
      pageCount: this.pages.length,
      pages: this.pages.map((p) => ({
        pageIndex: p.pageIndex,
        width: PAGE_WIDTH,
        height: PAGE_HEIGHT,
        rotation: 0,
      })),
      outline: [],
    };
    return this.info;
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
    const swapped = rotation === 90 || rotation === 270;
    const cssWidth = Math.max(1, Math.round((swapped ? PAGE_HEIGHT : PAGE_WIDTH) * options.scale));
    const cssHeight = Math.max(1, Math.round((swapped ? PAGE_WIDTH : PAGE_HEIGHT) * options.scale));

    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(options.scale * dpr, options.scale * dpr);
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
    const regex = buildOfficeSearchRegex(query, options);
    if (!regex) {
      return { query, matches: [] };
    }
    const matches: SearchMatch[] = [];
    for (const page of this.pages) {
      const content = await this.getPageText(page.pageIndex);
      matches.push(...findPageTextMatches(page.pageIndex, content.fullText, content.spans, regex));
    }
    return { query, matches };
  }

  dispose(): void {
    this.pages = [];
    this.info = null;
  }
}
