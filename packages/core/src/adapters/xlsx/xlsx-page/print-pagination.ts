import type { PrintPageInfo } from "../../../types.js";
import type { XlsxColumnWindow } from "../xlsx-page-columns.js";
import {
  getXlsxPrintColumns,
  measureXlsxPrintVerticalOverhead,
  measureXlsxPrintWidth,
} from "../xlsx-print-page.js";
import {
  XLSX_DEFAULT_ROW_H,
  XLSX_MAX_ROWS_PER_PAGE,
  type XlsxGridLayout,
} from "../xlsx-renderer.js";
import type { XlsxPrintMargins, XlsxPrintSettings, XlsxSheet } from "../xlsx-types.js";
import type { XlsxPageNumbering } from "./header-footer.js";
import { xlsxPaperDimensions } from "./print-paper-stock.js";

export type XlsxPrintRows = readonly [start: number, end: number];

export interface XlsxPrintContentArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PaperGeometry {
  width: number;
  height: number;
  contentArea: XlsxPrintContentArea;
}

export interface XlsxPaperLayout extends PaperGeometry {
  contentScale: number;
  rows: XlsxPrintRows;
  cols?: XlsxColumnWindow;
  /** What the header and footer codes of this page stand for. */
  numbering?: XlsxPageNumbering;
}

export interface XlsxPaperPage {
  info: PrintPageInfo;
  paper: XlsxPaperLayout;
}

const PX_PER_INCH = 96;
const MAX_TILES_PER_SCREEN_PAGE = 128;

function marginAxis(length: number, near = 0, far = 0): [number, number] {
  const usable = length - (near + far) * PX_PER_INCH;
  return usable >= 1 ? [near * PX_PER_INCH, usable] : [0, length];
}

function sheetPaper(sheet: XlsxSheet, contentWidth: number, requestedScale: number): PaperGeometry {
  const margins: XlsxPrintMargins | undefined = sheet.printSettings?.margins;
  const orientation = sheet.printSettings?.orientation;
  const [short, long] = xlsxPaperDimensions(sheet.printSettings?.paperSize);
  const [, portraitWidth] = marginAxis(short, margins?.left, margins?.right);
  const landscape = orientation
    ? orientation === "landscape"
    : Boolean(sheet.chartSheet) || contentWidth * requestedScale > portraitWidth;
  const width = landscape ? long : short;
  const height = landscape ? short : long;
  const [x, w] = marginAxis(width, margins?.left, margins?.right);
  const [y, h] = marginAxis(height, margins?.top, margins?.bottom);
  return { width, height, contentArea: { x, y, w, h } };
}

type MeasuredRows = Pick<XlsxGridLayout, "rowStart" | "rowEnd" | "rowHeights">;

function titleHeightBefore(sheet: XlsxSheet, layout: MeasuredRows) {
  const titles = sheet.printSettings?.titleRows;
  if (!titles || titles[1] - titles[0] + 1 > XLSX_MAX_ROWS_PER_PAGE) return () => 0;
  const offsets = [0];
  for (let row = titles[0]; row <= titles[1]; row++) {
    const height = sheet.hiddenRows?.has(row)
      ? 0
      : (layout.rowHeights[row - layout.rowStart] ??
        sheet.rowHeights?.get(row) ??
        sheet.defaultRowHeight ??
        XLSX_DEFAULT_ROW_H);
    offsets.push(offsets[offsets.length - 1] + height);
  }
  return (start: number) => offsets[Math.max(0, Math.min(offsets.length - 1, start - titles[0]))];
}

function rowSlices(
  layout: MeasuredRows,
  limit: number,
  titleHeight: (start: number) => number,
): XlsxPrintRows[] {
  const slices: XlsxPrintRows[] = [];
  let start = layout.rowStart;
  let used = 0;
  let available = limit - titleHeight(start);
  for (let row = start; row < layout.rowEnd; row++) {
    const size = layout.rowHeights[row - layout.rowStart] ?? 0;
    if (row > start && size > 0 && used > 0 && used + size > available) {
      slices.push([start, row]);
      start = row;
      available = limit - titleHeight(start);
      used = 0;
    }
    used += size;
  }
  slices.push([start, layout.rowEnd]);
  return slices;
}

/** Split columns instead of reducing an explicit Scale setting to fit all columns at once. */
function columnSlices(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  limit: number,
  maxSlices: number,
): XlsxColumnWindow[] {
  const [first, end] = getXlsxPrintColumns(sheet, layout);
  const slices: XlsxColumnWindow[] = [];
  let start = first;
  let used = 0;
  let available = limit - measureXlsxPrintWidth(sheet, layout, [start, start]);
  for (let col = first; col < end; col++) {
    const size = layout.colWidths[col] ?? 0;
    if (size > 0 && used > 0 && used + size > available) {
      if (slices.length + 1 >= maxSlices) return [];
      slices.push([start, col]);
      start = col;
      available = limit - measureXlsxPrintWidth(sheet, layout, [start, start]);
      used = 0;
    }
    used += size;
  }
  slices.push([start, end]);
  return slices;
}

function fitScale(fits: (scale: number) => boolean): number {
  if (fits(1)) return 1;
  let low = 0;
  let high = 1;
  // Page counts are monotonic with scale; keep the lower (known-to-fit) bound.
  for (let step = 0; step < 24; step++) {
    const mid = (low + high) / 2;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return low;
}

function scaleForFittedSheet(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  paper: PaperGeometry,
  fit: NonNullable<XlsxPrintSettings["fitToPages"]>,
  rowsAt: (scale: number) => XlsxPrintRows[],
): number {
  const width = paper.contentArea.w;
  return fitScale((k) => {
    if (fit.height && rowsAt(k).length > fit.height) return false;
    if (!fit.width) return true;
    const bands = columnSlices(sheet, layout, width / k, fit.width);
    return (
      bands.length > 0 &&
      bands.every((cols) => measureXlsxPrintWidth(sheet, layout, cols) <= width / k)
    );
  });
}

function planFittedPages(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  paper: PaperGeometry,
  scale: number,
  rowsAt: (scale: number) => XlsxPrintRows[],
): XlsxPaperLayout[] | undefined {
  if (scale <= 0) return undefined;
  const width = paper.contentArea.w;
  const rows = rowsAt(scale);
  const cols = columnSlices(
    sheet,
    layout,
    width / scale,
    Math.floor(MAX_TILES_PER_SCREEN_PAGE / rows.length),
  );
  if (!cols.length) return undefined;
  const plans = cols.flatMap((window) => {
    const contentScale = Math.min(scale, width / measureXlsxPrintWidth(sheet, layout, window));
    return rows.map((range) => ({ ...paper, contentScale, cols: window, rows: range }));
  });
  if (sheet.printSettings?.overThenDown)
    plans.sort((a, b) => a.rows[0] - b.rows[0] || a.cols[0] - b.cols[0]);
  return plans;
}

function paperRowsAt(sheet: XlsxSheet, layout: MeasuredRows, paper: PaperGeometry) {
  const overhead = measureXlsxPrintVerticalOverhead(sheet);
  const titleHeight = titleHeightBefore(sheet, layout);
  return (k: number) => rowSlices(layout, paper.contentArea.h / k - overhead, titleHeight);
}

interface SheetFitScale {
  paper: PaperGeometry;
  scale: number;
}

function planPaperPages(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  sharedFit?: SheetFitScale,
): XlsxPaperLayout[] {
  const width = measureXlsxPrintWidth(sheet, layout);
  const scale = sheet.printSettings?.scale ?? 1;
  const paper = sharedFit?.paper ?? sheetPaper(sheet, width, scale);
  const available = paper.contentArea;
  const slices = paperRowsAt(sheet, layout, paper);
  const fit = sheet.printSettings?.fitToPages;
  if (fit) {
    const fitAt = sharedFit?.scale ?? scaleForFittedSheet(sheet, layout, paper, fit, slices);
    const fitted = planFittedPages(sheet, layout, paper, fitAt, slices);
    if (fitted) return fitted;
  }
  // Extremely large tilings fall back to fit-to-width, keeping the amount of paper metadata bounded.
  if (sheet.printSettings?.scale && width * scale > available.w) {
    const rows = slices(scale);
    const maxColumns = Math.floor(MAX_TILES_PER_SCREEN_PAGE / rows.length);
    const columns = columnSlices(sheet, layout, available.w / scale, maxColumns);
    if (columns.length > 0) {
      const plans = columns.flatMap((cols) => {
        const contentScale = Math.min(
          scale,
          available.w / measureXlsxPrintWidth(sheet, layout, cols),
        );
        return rows.map((range) => ({ ...paper, contentScale, cols, rows: range }));
      });
      if (sheet.printSettings.overThenDown)
        plans.sort((a, b) => a.rows[0] - b.rows[0] || a.cols[0] - b.cols[0]);
      return plans;
    }
  }
  const contentScale = Math.min(scale, available.w / width);
  return slices(contentScale).map((rows) => ({ ...paper, contentScale, rows }));
}

interface SheetPrintSource {
  sheet: XlsxSheet;
  layout: XlsxGridLayout | null;
  sheetIndex?: number;
  printAreaIndex?: number;
}

const sheetKey = ({ sheet, sheetIndex, printAreaIndex }: SheetPrintSource) =>
  sheetIndex === undefined
    ? sheet
    : printAreaIndex === undefined
      ? sheetIndex
      : `${sheetIndex}:${printAreaIndex}`;

/** Column windows duplicate measured rows; take each row chunk only once. */
function joinMeasuredRows(layouts: XlsxGridLayout[]): MeasuredRows | undefined {
  const distinct = [...new Map(layouts.map((layout) => [layout.rowStart, layout])).values()];
  distinct.sort((a, b) => a.rowStart - b.rowStart);
  const first = distinct[0];
  if (!first) return undefined;
  const rowHeights: number[] = [];
  let rowEnd = first.rowStart;
  for (const layout of distinct) {
    if (layout.rowStart !== rowEnd) return undefined;
    rowHeights.push(...layout.rowHeights);
    rowEnd = layout.rowEnd;
  }
  return { rowStart: first.rowStart, rowEnd, rowHeights };
}

/** Calculate one fit from the worksheet's measured extent, not each screen slice. */
function fittedWorksheet(sheet: XlsxSheet, layouts: XlsxGridLayout[]): SheetFitScale | undefined {
  const first = layouts[0];
  const fit = sheet.printSettings?.fitToPages;
  if (!fit || !first || layouts.length < 2) return undefined;
  const rows = joinMeasuredRows(layouts);
  if (!rows) return undefined;
  // A column window shifts every x coordinate by the same amount, preserving the full extent.
  const columns = { ...first, visibleCols: undefined };
  const width = measureXlsxPrintWidth(sheet, columns);
  const paper = sheetPaper(sheet, width, 1);
  const scale = scaleForFittedSheet(sheet, columns, paper, fit, paperRowsAt(sheet, rows, paper));
  return scale > 0 ? { paper, scale } : undefined;
}

function fittedWorksheets(pages: readonly SheetPrintSource[]) {
  const groups = new Map<
    ReturnType<typeof sheetKey>,
    { sheet: XlsxSheet; layouts: XlsxGridLayout[] }
  >();
  for (const source of pages) {
    const { sheet, layout } = source;
    if (!sheet.printSettings?.fitToPages || !layout) continue;
    const key = sheetKey(source);
    const group = groups.get(key);
    if (group) group.layouts.push(layout);
    else groups.set(key, { sheet, layouts: [layout] });
  }
  const results = new Map<ReturnType<typeof sheetKey>, SheetFitScale>();
  for (const [key, { sheet, layouts }] of groups) {
    const fit = fittedWorksheet(sheet, layouts);
    if (fit) results.set(key, fit);
  }
  return results;
}

/**
 * Partition measured grid rows for paper. A break at a screen page boundary keeps every paper
 * page tied to exactly one source page, including for annotations and selected-page printing.
 */
export function paginateXlsxForPrint(
  pages: readonly SheetPrintSource[],
  fileName = "",
): XlsxPaperPage[] {
  const printPages: XlsxPaperPage[] = [];
  const sharedFit = fittedWorksheets(pages);
  for (const [sourcePageIndex, source] of pages.entries()) {
    const { sheet, layout } = source;
    if (!layout) continue;
    const fixed = sheet.printSettings?.firstPageNumber;
    const before = printPages.filter((page) => page.paper.numbering?.sheetName === sheet.name);
    for (const [index, paper] of planPaperPages(
      sheet,
      layout,
      sharedFit.get(sheetKey(source)),
    ).entries()) {
      const offset = before.length + index;
      const numbering = {
        page: fixed === undefined ? printPages.length + 1 : fixed + offset,
        total: 0,
        first: offset === 0,
        sheetName: sheet.name,
        fileName,
      };
      const { width, height } = paper;
      printPages.push({
        info: {
          pageIndex: printPages.length,
          sourcePageIndex,
          width,
          height,
          rotation: 0,
          ...(sheet.printSettings?.paperSize ? { paperSize: sheet.printSettings.paperSize } : {}),
        },
        paper: { ...paper, numbering },
      });
    }
  }
  for (const { paper } of printPages) {
    if (paper.numbering) paper.numbering.total = printPages.length;
  }
  return printPages;
}
