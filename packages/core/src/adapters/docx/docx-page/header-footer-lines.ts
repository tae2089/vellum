import { type DocxAnchor, parseAnchor } from "../docx-anchor.js";
import { resolveHeaderFooterEntryForPage } from "../docx-header-footer.js";
import type { DocxLayoutPage, LayoutLine } from "../docx-layout-types.js";
import { isSafeExternalUrl } from "../docx-link-target.js";
import { estimateTextWidth } from "../docx-metrics.js";
import { resolvePageFields } from "../docx-page-fields.js";
import { fontLineRatio } from "../docx-para/font-line-height.js";
import { buildTabLeader } from "../docx-para/tab-leader.js";
import type { DocxPageSetup, DocxParsedDocument, DocxRunStyle } from "../docx-types.js";
import { snapToGrid } from "./doc-grid.js";
import { pushHeaderPicture } from "./header/floating.js";
import { type CellPlace, layoutRow, placeCells } from "./header/table-layout.js";
import {
  applyHeaderTableMerges,
  attachHeaderBorders,
  type HeaderTableRowRecord,
} from "./header/table-merge.js";
import {
  footerTop,
  HEADER_FOOTER_LINE_HEIGHT,
  headerTop,
  sideHeight,
} from "./header-footer-space.js";
import { CELL_BREAK, HEADER_MARK } from "./header-rich.js";
import type { HeaderTab } from "./header-tabs.js";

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
  style: DocxRunStyle;
  href?: string;
  image?: { mediaPath: string; width: number; height: number };
  /** The anchor of a floating picture, which takes no room in its line. */
  anchor?: DocxAnchor;
  /** Tab fill: painted, but not part of the text of the page. */
  leader?: boolean;
  heavyTabLeader?: boolean;
  /** The next piece of the cell starts a new line. */
  newLine?: boolean;
  paragraph?: string;
}

interface Line {
  groups: Piece[][];
  /** Tab stops of the template line this one came from. */
  stops?: HeaderTab[];
  /** Height of a table row; its borders are drawn once around its lines. */
  rowHeight?: number;
  cells?: CellPlace[];
  gap?: number;
  gapAfter?: number;
  offGrid?: boolean;
  /** Column widths and `side:color:size` edges of the borders around the line. */
  borders: string[];
}

function formatted(format: string): DocxRunStyle {
  const [bold, italic, underline, color, size] = format.split(";");
  return {
    ...STYLE,
    bold: Boolean(bold),
    italic: Boolean(italic),
    underline: Boolean(underline),
    ...(color ? { color: `#${color}` } : {}),
    ...(size ? { fontSize: Number(size) } : {}),
  };
}

interface Reader {
  href?: string;
  style: DocxRunStyle;
  borders: string[];
  offGrid?: boolean;
}

function picturePiece(mark: string, style: DocxRunStyle): Piece {
  const [mediaPath = "", width, height, floating] = mark.split("|");
  const image = { mediaPath, width: Number(width), height: Number(height) };
  const anchor = floating ? parseAnchor(decodeURIComponent(floating)) : undefined;
  return { text: "", style, image, ...(anchor ? { anchor } : {}) };
}

/** Borders and table columns, a cell paragraph's format (`~`) or "off the grid" (`!`). */
function readLineMark(mark: string, reader: Reader, pieces: Piece[]) {
  if (mark === "!") reader.offGrid = true;
  else if (mark.startsWith("~"))
    pieces.push({ text: "", style: reader.style, paragraph: mark.slice(1) });
  else reader.borders.push(mark);
}

function parseGroup(group: string, reader: Reader): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  const push = (value: string) => {
    const { style, href } = reader;
    for (const [i, text] of value.split(CELL_BREAK).entries()) {
      if (i) pieces.push({ text: "", style, newLine: true });
      if (text) pieces.push({ text, style, ...(href ? { href } : {}) });
    }
  };
  for (const mark of group.matchAll(HEADER_MARK)) {
    push(group.slice(at, mark.index));
    at = mark.index + mark[0].length;
    const [, url, format, image, border] = mark;
    if (url !== undefined) reader.href = url && isSafeExternalUrl(url) ? url : undefined;
    if (format !== undefined) reader.style = format ? formatted(format) : STYLE;
    if (border !== undefined) readLineMark(border, reader, pieces);
    if (image !== undefined) pieces.push(picturePiece(image, reader.style));
  }
  push(group.slice(at));
  return pieces;
}

/** Splits a line into its tab-separated groups of formatted text and pictures. */
function parseLine(line: string): Line {
  const reader: Reader = { style: STYLE, borders: [] };
  const groups = line.split("\t").map((group) => parseGroup(group, reader));
  return { groups, borders: reader.borders, ...(reader.offGrid ? { offGrid: true } : {}) };
}

/** A table row becomes as many lines as its longest cell needs at the column widths. */
function wrapRow(content: Line): Line[] {
  const spec = content.borders.find((border) => border.split("|")[0]);
  if (!spec) return [content];
  const lines: Line[] = layoutRow(content.groups, spec).map((row, i) => ({
    ...content,
    ...row,
    borders: i ? [] : content.borders,
  }));
  const [first] = lines;
  if (first) first.rowHeight = lines.reduce((sum, line) => sum + lineSpace(line), 0);
  return lines;
}

/** The lines a template shows, each with the tab stops of its template line. */
function templateLines(text: string, tabs: HeaderTab[][] = []): Line[] {
  return text
    .split("\n")
    .filter(Boolean)
    .flatMap((line, i) => wrapRow({ ...parseLine(line), stops: tabs[i] ?? [] }));
}

/** Text of a header is drawn as tall as Word sets it, that of a table row with some room. */
function textHeight({ style }: Piece, inTable: boolean): number {
  return inTable ? Math.ceil(style.fontSize * 1.3) : style.fontSize * fontLineRatio(undefined);
}

/** A line is as tall as its largest text or picture; a table row has a least height. */
function lineHeight({ groups, borders, cells }: Line): number {
  const pieces = groups.flat();
  // A paragraph that only anchors pictures is not part of the header's height.
  if (pieces.length && !borders.length && pieces.every((piece) => piece.anchor)) return 0;
  const inTable = Boolean(cells || borders.length);
  return Math.max(
    inTable ? HEADER_FOOTER_LINE_HEIGHT : 0,
    ...pieces
      .filter((piece) => !piece.anchor)
      .map((piece) => piece.image?.height ?? textHeight(piece, inTable)),
  );
}

/** On a line grid a text line takes whole rows; table rows and lines off the grid do not. */
function gridHeight(line: Line, setup?: DocxPageSetup): number {
  const height = lineHeight(line);
  return setup && height && !line.cells && !line.offGrid ? snapToGrid(height, setup) : height;
}

const lineSpace = (line: Line, setup?: DocxPageSetup) =>
  (line.gap ?? 0) + gridHeight(line, setup) + (line.gapAfter ?? 0);

/** The floating pictures of a header template, each with the top of its line. */
export function headerPictures(text: string, setup?: DocxPageSetup) {
  let top = 0;
  return templateLines(text).flatMap((line) => {
    const y = top;
    top += lineSpace(line, setup);
    return line.groups
      .flat()
      .flatMap((piece) =>
        piece.anchor && piece.image ? [{ y, anchor: piece.anchor, image: piece.image }] : [],
      );
  });
}

const heightOf = (lines: Line[], setup?: DocxPageSetup) =>
  lines.reduce((sum, line) => sum + lineSpace(line, setup), 0);

/** Heights of the lines of a header or footer template, for the space it takes. */
export function headerFooterHeight(text: string, setup?: DocxPageSetup): number {
  return heightOf(templateLines(text), setup);
}

/** The height of the lines that show something, which the body must not cover. */
export function shownHeaderHeight(text: string, setup?: DocxPageSetup): number {
  const shows = (piece: Piece) => piece.text.trim() || piece.image;
  return heightOf(
    templateLines(text).filter(({ groups }) => groups.flat().some(shows)),
    setup,
  );
}

/** Horizontal position of every piece, measured from the left margin. */
function placePieces(content: Line, width: number, align: string) {
  const { groups, stops = [], cells } = content;
  const sized = groups.map((pieces) =>
    pieces.map((piece) => ({
      ...piece,
      width: piece.anchor ? 0 : (piece.image?.width ?? estimateTextWidth(piece.text, piece.style)),
    })),
  );
  if (cells) return placeCells(sized, cells);
  const resolved = stops
    .map((stop) => ({ ...stop, posPt: stop.relative ? stop.posPt * width : stop.posPt }))
    .sort((a, b) => a.posPt - b.posPt);
  const total = sized.flat().reduce((sum, piece) => sum + piece.width, 0);
  const free = width - total;
  // Alignment applies to lines without tabs; tab stops are measured from the margin.
  let end = sized.length > 1 ? 0 : align === "center" ? free / 2 : align === "right" ? free : 0;
  return sized.flatMap((pieces, i) => {
    const size = pieces.reduce((sum, piece) => sum + piece.width, 0);
    let x = end;
    if (i > 0) {
      // A table cell starts exactly at its stop, also when the text before it is short.
      const stop = resolved.find((s) => s.posPt > end + 0.5);
      const pos = stop?.posPt ?? (Math.floor(end / DEFAULT_TAB_PT) + 1) * DEFAULT_TAB_PT;
      x = Math.max(end, pos - stopShift(stop?.align, pieces, size));
    }
    const leader = i > 0 ? leaderPiece(resolved, end, x, pieces[0]?.style ?? STYLE) : undefined;
    end = x + size;
    let offset = x;
    const text = pieces.map((piece, at) => {
      const placed = { ...piece, x: offset, startsGroup: i > 0 && at === 0 };
      offset += piece.width;
      return placed;
    });
    return leader ? [leader, ...text] : text;
  });
}

/** How far before its stop a tab group starts; a decimal stop holds the decimal point. */
function stopShift(
  align: HeaderTab["align"] | undefined,
  pieces: Array<{ text: string; style: DocxRunStyle; width: number }>,
  size: number,
): number {
  if (align === "right") return size;
  if (align === "center") return size / 2;
  if (align !== "decimal") return 0;
  let before = 0;
  for (const piece of pieces) {
    const point = piece.text.indexOf(".");
    if (point >= 0) return before + estimateTextWidth(piece.text.slice(0, point), piece.style);
    before += piece.width;
  }
  return size;
}

/** The fill of the stop a tab group was moved to, over the gap before it (#3409). */
function leaderPiece(
  stops: HeaderTab[],
  end: number,
  x: number,
  style: DocxRunStyle,
): (Piece & { x: number; width: number; startsGroup: boolean }) | undefined {
  const stop = stops.find((s) => s.posPt > end + 0.5);
  const run = buildTabLeader(stop?.leader, end, x - end, style, estimateTextWidth);
  if (!run) return undefined;
  const { text, width, heavyTabLeader } = run;
  const heavy = heavyTabLeader ? { heavyTabLeader } : {};
  return { text, width, x: run.x, style: run.style, startsGroup: false, leader: true, ...heavy };
}

type GroupRun = LayoutLine["runs"][number] & { startsGroup?: boolean; leader?: boolean };

/**
 * A header line cut where its tab groups and table cells begin, so that the page text has a
 * tab between them while the drawing stays the same (#2511).
 */
export function textChunks(line: LayoutLine): LayoutLine[] {
  const chunks: GroupRun[][] = [];
  for (const run of line.runs as GroupRun[]) {
    if (run.leader) continue;
    if (!chunks.length || run.startsGroup) chunks.push([]);
    chunks.at(-1)?.push(run);
  }
  const [only = []] = chunks;
  if (chunks.length < 2) return [{ ...line, runs: only }];
  return chunks.map((runs, i) =>
    i ? { ...line, runs, joinBefore: "\t" as LayoutLine["joinBefore"] } : { ...line, runs },
  );
}

/** Text becomes runs of the line; pictures go to the page. */
function fillLine(
  page: DocxLayoutPage,
  setup: DocxPageSetup,
  line: LayoutLine,
  pieces: ReturnType<typeof placePieces>,
) {
  for (const piece of pieces) {
    if (piece.image) {
      if (piece.anchor) pushHeaderPicture(page, setup, line.y, piece.image, piece.anchor);
      else page.images.push({ ...piece.image, x: line.x + piece.x, y: line.y });
      continue;
    }
    const run: GroupRun = {
      text: piece.text,
      x: piece.x,
      width: piece.width,
      style: piece.style,
      ...(piece.href ? { hyperlink: piece.href } : {}),
      ...(piece.startsGroup ? { startsGroup: true } : {}),
      ...(piece.leader ? { leader: true } : {}),
      ...(piece.heavyTabLeader ? { heavyTabLeader: true } : {}),
    };
    line.runs.push(run);
  }
}

function entryLines(
  entry: ReturnType<typeof resolveHeaderFooterEntryForPage>,
  page: DocxLayoutPage,
  setup: DocxPageSetup,
  top: () => number,
): LayoutLine[] {
  const parsed = templateLines(resolvePageFields(entry.text, page), entry.tabs);
  const width = page.width - setup.marginLeft - setup.marginRight;
  let y = top();
  const tableRows: HeaderTableRowRecord[] = [];
  const extraLines: LayoutLine[] = [];
  const result = parsed.map((content) => {
    const height = gridHeight(content, setup);
    const rowTop = y;
    y += content.gap ?? 0;
    const line: LayoutLine = { x: setup.marginLeft, y, width, height, align: "left", runs: [] };
    y += height + (content.gapAfter ?? 0);
    fillLine(page, setup, line, placePieces(content, width, entry.align));
    if (content.borders.length > 0) {
      page.paraBoxes ??= [];
      const rowBottom = rowTop + (content.rowHeight ?? y - rowTop);
      attachHeaderBorders(
        tableRows,
        page.paraBoxes,
        content.borders,
        Boolean(content.cells),
        rowTop,
        rowBottom,
        content.rowHeight,
        line,
      );
    }
    return line;
  });
  applyHeaderTableMerges(tableRows, extraLines);
  return extraLines.length > 0 ? [...result, ...extraLines] : result;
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
    ...entryLines(resolve("footers"), page, setup, () =>
      footerTop(page.height, setup, sideHeight(doc, page, "footers", setup)),
    ),
  ];
}
