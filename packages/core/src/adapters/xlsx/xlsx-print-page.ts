import type {
  XlsxPaperLayout,
  XlsxPrintContentArea,
  XlsxPrintRows,
} from "./xlsx-page/print-pagination.js";
import { columnExtent, type XlsxColumnWindow } from "./xlsx-page-columns.js";
import {
  computeXlsxGridLayout,
  XLSX_MAX_ROWS_PER_PAGE,
  type XlsxGridLayout,
} from "./xlsx-renderer.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

/** Keeps the outer half of a border on the paper when it runs along the edge. */
const EDGE = 2;
const HEADING_W = 42;
const HEADING_H = 26;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A part of the sheet: what to show of a layout, and how far to move it to its place on paper. */
interface PrintPane {
  layout: XlsxGridLayout;
  clip: Rect;
  dx: number;
  dy: number;
  /** Repeated title rows and columns show their cells only, not the drawings over them. */
  drawings: boolean;
  rows?: XlsxPrintRows;
}

interface Heading extends Rect {
  label: number;
}

export interface XlsxPrintPage {
  width: number;
  height: number;
  contentScale: number;
  contentArea: XlsxPrintContentArea;
  panes: PrintPane[];
  columnHeadings: Heading[];
  rowHeadings: Heading[];
}

/** One stretch along the paper, taken from `from` in the layout and placed at `to`. */
interface Band {
  from: number;
  to: number;
  size: number;
}

/** The part of a title range that lies before this page, which is the part to repeat. */
function titlesBefore(
  titles: [number, number] | undefined,
  start: number,
): XlsxColumnWindow | null {
  if (!titles || titles[0] >= start) return null;
  return [titles[0], Math.min(titles[1] + 1, start)];
}

function titleRowLayout(
  sheet: XlsxSheet,
  page: XlsxGridLayout,
  start: number,
): XlsxGridLayout | null {
  const rows = titlesBefore(sheet.printSettings?.titleRows, start);
  if (!rows || rows[1] - rows[0] > XLSX_MAX_ROWS_PER_PAGE) return null;
  const cells: XlsxCell[] = [];
  for (let r = rows[0]; r < rows[1]; r++) {
    for (let c = 0; c < page.colWidths.length; c++) {
      const cell = sheet.cells.get(`${r}:${c}`);
      if (cell) cells.push(cell);
    }
  }
  return computeXlsxGridLayout(sheet, rows[0], rows[1], page, cells);
}

function rowBand(
  layout: XlsxGridLayout,
  to: number,
  [start, end]: XlsxPrintRows = [layout.rowStart, layout.rowEnd],
): Band {
  const first = start - layout.rowStart;
  const last = end - layout.rowStart - 1;
  const from = layout.rowYs[first] ?? 0;
  const bottom = (layout.rowYs[last] ?? from) + (layout.rowHeights[last] ?? 0);
  return { from, to, size: bottom - from };
}

export function getXlsxPrintColumns(sheet: XlsxSheet, layout: XlsxGridLayout): XlsxColumnWindow {
  const count = layout.colWidths.length;
  const [start, end] = layout.visibleCols ?? [0, count];
  const area = sheet.printSettings?.cols;
  return area ? [Math.max(start, area[0]), Math.min(end, area[1] + 1)] : [start, end];
}

function headings(
  layout: XlsxGridLayout,
  axis: "row" | "column",
  [start, end]: XlsxColumnWindow,
  shift: number,
): Heading[] {
  const out: Heading[] = [];
  for (let i = start; i < end; i++) {
    if (axis === "column") {
      const w = layout.colWidths[i] ?? 0;
      if (w > 0)
        out.push({ label: i, x: (layout.colXs[i] ?? 0) + shift, y: EDGE, w, h: HEADING_H });
      continue;
    }
    const h = layout.rowHeights[i - layout.rowStart] ?? 0;
    const y = (layout.rowYs[i - layout.rowStart] ?? 0) + shift;
    if (h > 0) out.push({ label: i, x: 0, y, w: HEADING_W, h });
  }
  return out;
}

interface PrintColumns {
  width: number;
  contentWidth: number;
  body: Band;
  cols: XlsxColumnWindow;
  titles: Band | null;
  titleCols: XlsxColumnWindow | null;
}

/** Places the title columns next to the headings and the columns of the page after them. */
function placeColumns(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  headingW: number,
  paperWidth?: number,
  cols: XlsxColumnWindow = getXlsxPrintColumns(sheet, layout),
): PrintColumns {
  const settings = sheet.printSettings;
  const titleCols = titlesBefore(settings?.titleCols, cols[0]);
  const [left, right] = columnExtent(layout, cols);
  const [titleLeft, titleRight] = titleCols ? columnExtent(layout, titleCols) : [0, 0];
  const titleW = titleRight - titleLeft;
  const contentW = headingW + titleW + right - left;
  const contentWidth = EDGE + contentW + 16;
  const width = paperWidth ?? Math.max(842, contentWidth);
  const near = EDGE + headingW;
  const rightToLeft = Boolean(sheet.rightToLeft);
  const titles: Band = {
    from: titleLeft,
    to: rightToLeft ? width - near - titleW : near,
    size: titleW,
  };
  const body: Band = {
    from: left,
    to: rightToLeft ? width - EDGE - contentW : near + titleW,
    size: right - left,
  };
  if (!settings?.cols && cols[1] >= layout.colWidths.length) {
    // Drawings may reach past the last column, but not past a page break or the print area.
    const space = rightToLeft ? body.to : width - body.to - body.size;
    body.size += space;
    if (rightToLeft) {
      body.from -= space;
      body.to -= space;
    }
  }
  return { width, contentWidth, body, cols, titles: titleCols && titles, titleCols };
}

export function measureXlsxPrintWidth(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  cols?: XlsxColumnWindow,
): number {
  return placeColumns(sheet, layout, sheet.printSettings?.headings ? HEADING_W : 0, undefined, cols)
    .contentWidth;
}

export function measureXlsxPrintVerticalOverhead(sheet: XlsxSheet): number {
  return EDGE + 24 + (sheet.printSettings?.headings ? HEADING_H : 0);
}

/**
 * What to show of a band. Its ends grow by half a pixel so that thin borders print whole, except
 * where it meets another band: each side then draws its own half.
 */
function shownPart({ from, size }: Band, meets?: "start" | "end"): [start: number, size: number] {
  if (size <= 0) return [from, 0];
  const start = from - (meets === "start" ? 0 : 0.5);
  return [start, from + size + (meets === "end" ? 0 : 0.5) - start];
}

const clipRect = ([x, w]: [number, number], [y, h]: [number, number]): Rect => ({ x, y, w, h });

function shiftOf(band: Band): number {
  return band.to - band.from;
}

function rowHeadings(
  layout: XlsxGridLayout,
  band: Band,
  x: number,
  [start, end]: XlsxPrintRows = [layout.rowStart, layout.rowEnd],
): Heading[] {
  const rows: XlsxColumnWindow = [start, end];
  return headings(layout, "row", rows, shiftOf(band)).map((heading) => ({ ...heading, x }));
}

function printPanes(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  across: PrintColumns,
  rows: Band,
  titleRows: XlsxGridLayout | null,
  titleBand: Band | null,
  window?: XlsxPrintRows,
): PrintPane[] {
  const titlesMeet = sheet.rightToLeft ? "start" : "end";
  const bodyMeets = sheet.rightToLeft ? "end" : "start";
  const pane = (grid: XlsxGridLayout, x: Band, y: Band, drawings: boolean): PrintPane => ({
    layout: grid,
    clip: clipRect(
      shownPart(x, across.titles ? (x === across.titles ? titlesMeet : bodyMeets) : undefined),
      shownPart(y, titleBand ? (y === titleBand ? "end" : "start") : undefined),
    ),
    dx: shiftOf(x),
    dy: shiftOf(y),
    drawings,
    rows: y === rows ? window : undefined,
  });
  const panes = [pane(layout, across.body, rows, true)];
  if (across.titles) panes.push(pane(layout, across.titles, rows, false));
  if (titleRows && titleBand) {
    panes.push(pane(titleRows, across.body, titleBand, false));
    if (across.titles) panes.push(pane(titleRows, across.titles, titleBand, false));
  }
  return panes;
}

function fitPrintRows(rows: Band, drawPastLastRow: boolean, paper?: XlsxPaperLayout) {
  const neededHeight = rows.to + rows.size + 24;
  const height = paper?.height ?? Math.max(595, neededHeight);
  const availableHeight = paper?.contentArea.h ?? height;
  const contentScale = paper ? Math.min(paper.contentScale, availableHeight / neededHeight) : 1;
  // Drawings may reach past the last row, but not past a page break or the print area.
  if (drawPastLastRow) rows.size = availableHeight / contentScale - rows.to;
  return { height, contentScale };
}

/**
 * Lays out a page as the print settings of the file describe it: no title band, headings and
 * gridlines only on request, the columns of the print area, and repeated titles
 * (#2470, #2471, #2472).
 */
export function buildXlsxPrintPage(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  paper?: XlsxPaperLayout,
): XlsxPrintPage {
  const withHeadings = Boolean(sheet.printSettings?.headings);
  const top = EDGE + (withHeadings ? HEADING_H : 0);
  const titleRows = titleRowLayout(sheet, layout, paper?.rows[0] ?? layout.rowStart);
  const titleBand = titleRows ? rowBand(titleRows, top) : null;
  const rows = rowBand(layout, top + (titleBand?.size ?? 0), paper?.rows);
  const drawPastLastRow =
    !sheet.printSettings?.areas && (paper?.rows[1] ?? layout.rowEnd) >= sheet.rows;
  const { height, contentScale } = fitPrintRows(rows, drawPastLastRow, paper);

  const across = placeColumns(
    sheet,
    layout,
    withHeadings ? HEADING_W : 0,
    paper && paper.contentArea.w / contentScale,
    paper?.cols,
  );
  const page: XlsxPrintPage = {
    width: paper?.width ?? across.width,
    height,
    contentScale,
    contentArea: paper?.contentArea ?? { x: 0, y: 0, w: across.width, h: height },
    panes: printPanes(sheet, layout, across, rows, titleRows, titleBand, paper?.rows),
    columnHeadings: [],
    rowHeadings: [],
  };
  if (!withHeadings) return page;

  page.columnHeadings = headings(layout, "column", across.cols, shiftOf(across.body));
  if (across.titles && across.titleCols) {
    page.columnHeadings.push(
      ...headings(layout, "column", across.titleCols, shiftOf(across.titles)),
    );
  }
  const x = sheet.rightToLeft ? across.width - EDGE - HEADING_W : EDGE;
  page.rowHeadings = rowHeadings(layout, rows, x, paper?.rows);
  if (titleRows && titleBand) page.rowHeadings.push(...rowHeadings(titleRows, titleBand, x));
  return page;
}

/** Draws the column letters and row numbers that the print options ask for. */
export function drawXlsxPrintHeadings(
  ctx: CanvasRenderingContext2D,
  page: XlsxPrintPage,
  fontStack: string,
  columnLabel: (col: number) => string,
): void {
  ctx.font = `600 11px ${fontStack}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  const draw = ({ x, y, w, h }: Heading, label: string) => {
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = "#475569";
    ctx.fillText(label, x + w / 2, y + h / 2);
  };
  for (const heading of page.columnHeadings) draw(heading, columnLabel(heading.label));
  for (const heading of page.rowHeadings) draw(heading, String(heading.label + 1));
  ctx.textAlign = "left";
}

/** Moves a pane to its place and hides the rest of the sheet, keeping borders on its edges. */
export function enterXlsxPrintPane(ctx: CanvasRenderingContext2D, pane: PrintPane): void {
  const { x, y, w, h } = pane.clip;
  ctx.translate(pane.dx, pane.dy);
  ctx.beginPath();
  if (w > 0 && h > 0) ctx.rect(x, y, w, h);
  else ctx.rect(0, 0, 0, 0);
  ctx.clip();
}
