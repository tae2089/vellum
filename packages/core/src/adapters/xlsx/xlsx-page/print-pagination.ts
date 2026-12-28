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

function titleHeightBefore(sheet: XlsxSheet, layout: XlsxGridLayout) {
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
  layout: XlsxGridLayout,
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

function planFittedPages(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  paper: PaperGeometry,
  fit: NonNullable<XlsxPrintSettings["fitToPages"]>,
  rowsAt: (scale: number) => XlsxPrintRows[],
): XlsxPaperLayout[] | undefined {
  const width = paper.contentArea.w;
  const scale = fitScale((k) => {
    if (fit.height && rowsAt(k).length > fit.height) return false;
    if (!fit.width) return true;
    const bands = columnSlices(sheet, layout, width / k, fit.width);
    return (
      bands.length > 0 &&
      bands.every((cols) => measureXlsxPrintWidth(sheet, layout, cols) <= width / k)
    );
  });
  if (scale <= 0) return undefined;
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

function planPaperPages(sheet: XlsxSheet, layout: XlsxGridLayout): XlsxPaperLayout[] {
  const width = measureXlsxPrintWidth(sheet, layout);
  const scale = sheet.printSettings?.scale ?? 1;
  const paper = sheetPaper(sheet, width, scale);
  const available = paper.contentArea;
  const overhead = measureXlsxPrintVerticalOverhead(sheet);
  const titleHeight = titleHeightBefore(sheet, layout);
  const slices = (k: number) => rowSlices(layout, available.h / k - overhead, titleHeight);
  const fit = sheet.printSettings?.fitToPages;
  if (fit) {
    const fitted = planFittedPages(sheet, layout, paper, fit, slices);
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

/**
 * Partition measured grid rows for paper. A break at a screen page boundary keeps every paper
 * page tied to exactly one source page, including for annotations and selected-page printing.
 */
export function paginateXlsxForPrint(
  pages: readonly { sheet: XlsxSheet; layout: XlsxGridLayout | null }[],
  fileName = "",
): XlsxPaperPage[] {
  const printPages: XlsxPaperPage[] = [];
  for (const [sourcePageIndex, { sheet, layout }] of pages.entries()) {
    if (!layout) continue;
    const fixed = sheet.printSettings?.firstPageNumber;
    const before = printPages.filter((page) => page.paper.numbering?.sheetName === sheet.name);
    for (const [index, paper] of planPaperPages(sheet, layout).entries()) {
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
