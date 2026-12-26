import { helveticaWidth1000 } from "./pdf-helvetica-width.js";

export interface PortfolioFileEntry {
  fileName: string;
  mimeType: string;
  description?: string;
  bytes: Uint8Array;
}

export const COVER_FONT_SIZE = 14;
export const COVER_MARGIN = 54;
export const COVER_BASELINE = 720;
export const COVER_LINE_STEP = 18;
const LINES_PER_PAGE = Math.floor((COVER_BASELINE - COVER_MARGIN) / COVER_LINE_STEP);
// Work in integer Helvetica units so that rounding never accumulates across a line.
const LINE_WIDTH = Math.floor(((612 - 2 * COVER_MARGIN) * 1000) / COVER_FONT_SIZE);

function displayText(text: string): string {
  return text.replace(/[^\x20-\x7e]/g, "_");
}

function width(text: string): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) total += helveticaWidth1000(text.charCodeAt(i));
  return total;
}

/** Keep the extension and size together when possible, even at a line break. */
function wrap(text: string, suffix = ""): string[] {
  const lines: string[] = [];
  let start = 0;
  let used = 0;
  for (let i = 0; i < text.length; i++) {
    const advance = helveticaWidth1000(text.charCodeAt(i));
    if (used + advance > LINE_WIDTH) {
      lines.push(text.slice(start, i));
      start = i;
      used = 0;
    }
    used += advance;
  }
  if (used + width(suffix) > LINE_WIDTH) {
    lines.push(text.slice(start));
    start = text.length;
  }
  lines.push(text.slice(start) + suffix);
  return lines;
}

function fileLines(file: PortfolioFileEntry, index: number): string[] {
  const name = displayText(file.fileName);
  const size = ` (${file.bytes.byteLength} B)`;
  const dot = name.lastIndexOf(".");
  const prefix = `${index + 1}. `;
  if (dot >= 0 && width(name.slice(dot)) + width(size) <= LINE_WIDTH) {
    return wrap(prefix + name.slice(0, dot), name.slice(dot) + size);
  }
  return wrap(prefix + name, size);
}

export function portfolioCoverPages(
  title: string,
  files: readonly PortfolioFileEntry[],
): string[][] {
  const pages: string[][] = [];
  let page: string[] = [];
  function append(lines: string[]) {
    // Keep a normal entry on one page. An exceptionally long entry can span pages.
    if (lines.length <= LINES_PER_PAGE && page.length + lines.length > LINES_PER_PAGE) {
      pages.push(page);
      page = [];
    }
    for (const line of lines) {
      if (page.length === LINES_PER_PAGE) {
        pages.push(page);
        page = [];
      }
      page.push(line);
    }
  }
  append(wrap(displayText(title)));
  for (const [index, file] of files.entries()) append(fileLines(file, index));
  pages.push(page);
  return pages;
}
