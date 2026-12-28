import { resolveHeaderFooterEntryForPage } from "../docx-header-footer.js";
import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { isSafeExternalUrl } from "../docx-link-target.js";
import { estimateTextWidth } from "../docx-metrics.js";
import { resolvePageFields } from "../docx-page-fields.js";
import type { DocxPageSetup, DocxParsedDocument, DocxRunStyle } from "../docx-types.js";
import { footerTop, HEADER_FOOTER_LINE_HEIGHT, headerTop } from "./header-footer-space.js";
import type { HeaderTab } from "./header-tabs.js";
import { LINK_MARK } from "./header-text.js";

const DEFAULT_TAB_PT = 36;
const STYLE: DocxRunStyle = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  fontSize: 9,
  color: "#6b7280",
  highlight: null,
  fontFamily: "sans-serif",
};

interface Piece {
  text: string;
  href?: string;
}

/** Splits a line into its tab-separated groups of plain and linked text. */
function tabGroups(line: string): Piece[][] {
  let href: string | undefined;
  return line.split("\t").map((group) => {
    // Odd entries of the split are the link targets between the marks.
    const pieces: Piece[] = [];
    for (const [i, part] of group.split(LINK_MARK).entries()) {
      if (i % 2) href = part && isSafeExternalUrl(part) ? part : undefined;
      else if (part) pieces.push({ text: part, ...(href ? { href } : {}) });
    }
    return pieces;
  });
}

/** Horizontal position of every piece, measured from the left margin. */
function placePieces(line: string, stops: HeaderTab[], width: number, align: string) {
  const groups = tabGroups(line).map((pieces) =>
    pieces.map((piece) => ({ ...piece, width: estimateTextWidth(piece.text, STYLE) })),
  );
  const resolved = stops
    .map((stop) => ({ ...stop, posPt: stop.relative ? stop.posPt * width : stop.posPt }))
    .sort((a, b) => a.posPt - b.posPt);
  const total = groups.flat().reduce((sum, piece) => sum + piece.width, 0);
  const free = width - total;
  // Alignment applies to lines without tabs; tab stops are measured from the margin.
  let end = groups.length > 1 ? 0 : align === "center" ? free / 2 : align === "right" ? free : 0;
  return groups.flatMap((pieces, i) => {
    const size = pieces.reduce((sum, piece) => sum + piece.width, 0);
    let x = end;
    if (i > 0) {
      const stop = resolved.find((s) => s.posPt > end + 0.5);
      const pos = stop?.posPt ?? (Math.floor(end / DEFAULT_TAB_PT) + 1) * DEFAULT_TAB_PT;
      const shift = stop?.align === "right" ? size : stop?.align === "center" ? size / 2 : 0;
      x = Math.max(end, pos - shift);
    }
    end = x + size;
    let offset = x;
    return pieces.map((piece) => {
      const placed = { ...piece, x: offset };
      offset += piece.width;
      return placed;
    });
  });
}

function entryLines(
  entry: ReturnType<typeof resolveHeaderFooterEntryForPage>,
  page: DocxLayoutPage,
  setup: DocxPageSetup,
  top: (lines: number) => number,
): LayoutLine[] {
  const lines = resolvePageFields(entry.text, page).split("\n").filter(Boolean);
  const width = page.width - setup.marginLeft - setup.marginRight;
  return lines.map((line, i) => ({
    x: setup.marginLeft,
    y: top(lines.length) + i * HEADER_FOOTER_LINE_HEIGHT,
    width,
    height: HEADER_FOOTER_LINE_HEIGHT,
    align: "left",
    runs: placePieces(line, entry.tabs?.[i] ?? [], width, entry.align).map((piece) => ({
      text: piece.text,
      x: piece.x,
      width: piece.width,
      style: STYLE,
      ...(piece.href ? { hyperlink: piece.href } : {}),
    })),
  }));
}

/** The header and footer of one page as positioned lines, for drawing, search and links. */
export function headerFooterLines(
  page: DocxLayoutPage,
  doc: DocxParsedDocument,
  totalPages: number,
): LayoutLine[] {
  const setup = page.pageSetup ?? doc.pageSetup;
  const pageNo = page.displayPageNumber ?? page.pageIndex + 1;
  const resolve = (side: "headers" | "footers") =>
    resolveHeaderFooterEntryForPage(
      setup[side] ?? doc[side],
      (side === "headers" ? doc.headerText : doc.footerText) ?? "",
      pageNo,
      totalPages,
      page.sectionPageNumber ?? pageNo,
      setup.pageNumberFormat,
    );
  return [
    ...entryLines(resolve("headers"), page, setup, () => headerTop(setup)),
    ...entryLines(resolve("footers"), page, setup, (n) => footerTop(page.height, setup, n)),
  ];
}
