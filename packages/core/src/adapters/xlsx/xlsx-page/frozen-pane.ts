import { documentWarnings } from "../../../document-warnings.js";
import type { PageInfo } from "../../../types.js";
import { drawXlsxSheetHeaders } from "../xlsx-cell-style-draw.js";
import { XLSX_BANNER_H, type XlsxGridLayout } from "../xlsx-renderer.js";
import type { XlsxSheet } from "../xlsx-types.js";
import type { SheetPageState } from "./sheet-pages.js";

type FrozenPage = NonNullable<PageInfo["xlsxFrozenPane"]>;

const sum = (values: readonly number[], count: number) =>
  values.slice(0, count).reduce((total, value) => total + value, 0);

const repeatedRows = new WeakMap<XlsxGridLayout, XlsxGridLayout>();

/** Continuation pages have a screen-only band with cells from the beginning of this sheet. */
export function repeatedFrozenRowsLayout(layout: XlsxGridLayout): XlsxGridLayout | undefined {
  return repeatedRows.get(layout);
}

/** The screen banner belongs to the current page; draw only the repeated row numbers here. */
export function drawRepeatedFrozenRowHeadings(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  band: XlsxGridLayout,
  fontStack: string,
): void {
  if (!band.rowHeaderW) return;
  const top = XLSX_BANNER_H + band.colHeaderH;
  const height = sum(band.rowHeights, band.rowHeights.length);
  ctx.save();
  ctx.beginPath();
  ctx.rect(band.rowHeaderX, top, band.rowHeaderW, height);
  ctx.clip();
  drawXlsxSheetHeaders(
    ctx,
    sheet,
    { ...band, colWidths: [], height: top + height },
    fontStack,
    XLSX_BANNER_H,
    false,
    () => "",
  );
  ctx.restore();
}

function placeRepeatedRows(page: SheetPageState, layout: XlsxGridLayout, band: XlsxGridLayout) {
  const offset = sum(band.rowHeights, band.rowHeights.length);
  const rowYs = layout.rowYs.map((y) => y + offset);
  const bottom = (rowYs.at(-1) ?? 0) + (layout.rowHeights.at(-1) ?? 0);
  const height = Math.max(layout.height, bottom + 24);
  const shifted = { ...layout, rowYs, height };
  repeatedRows.set(shifted, band);
  return { ...page, height, layout: shifted };
}

/** Reuse the measured first page, preserving each column window and not changing print rows. */
export function repeatFrozenRowsOnScreenPages(pages: SheetPageState[]): SheetPageState[] {
  const sheet = pages[0]?.sheet;
  const rows = sheet?.frozenPane?.rows ?? 0;
  if (!rows || sheet?.chartSheet || pages.length < 2) return pages;
  const bands = new Map<number, XlsxGridLayout>();
  for (const { layout } of pages) {
    if (layout?.rowStart !== 0 || layout.rowEnd < rows) continue;
    bands.set(layout.visibleCols?.[0] ?? 0, {
      ...layout,
      rowEnd: rows,
      rowYs: layout.rowYs.slice(0, rows),
      rowHeights: layout.rowHeights.slice(0, rows),
    });
  }
  if (!bands.size) return pages;
  return pages.map((page) => {
    const { layout } = page;
    if (!layout || layout.rowStart < rows) return page;
    const band = bands.get(layout.visibleCols?.[0] ?? 0);
    return band ? placeRepeatedRows(page, layout, band) : page;
  });
}

/** Use the measured screen grid, including sheet headings and zero-height hidden cells. */
export function frozenPaneOnPage(page: SheetPageState, info: PageInfo): FrozenPage | undefined {
  const { layout, sheet } = page;
  const pane = sheet.frozenPane;
  if (!pane || !layout || sheet.chartSheet) return undefined;
  const [firstCol, lastCol] = layout.visibleCols ?? [0, layout.colWidths.length];
  const rowGrid = repeatedFrozenRowsLayout(layout) ?? layout;
  const rowHeight =
    pane.rows > 0 && rowGrid.rowStart === 0 && pane.rows <= rowGrid.rowHeights.length
      ? XLSX_BANNER_H + layout.colHeaderH + sum(rowGrid.rowHeights, pane.rows)
      : 0;
  const columnWidth =
    pane.columns > 0 && firstCol === 0 && pane.columns <= lastCol
      ? layout.rowHeaderW + sum(layout.colWidths, pane.columns)
      : 0;
  if (!rowHeight && !columnWidth) return undefined;
  return {
    rowHeight: (rowHeight * info.height) / layout.height,
    columnWidth: (columnWidth * info.width) / layout.width,
    ...(sheet.rightToLeft ? { rightToLeft: true } : {}),
  };
}
export function applyXlsxFrozenPanePages(
  source: readonly SheetPageState[],
  pages: readonly PageInfo[],
  warnings: string[],
): void {
  for (const [index, original] of source.entries()) {
    const pane = original.sheet.frozenPane;
    const page = pages[index];
    if (!pane || !page) continue;
    const bands = frozenPaneOnPage(original, page);
    if (bands) page.xlsxFrozenPane = bands;
    const missingRow = pane.rows > 0 && !bands?.rowHeight;
    const missingColumn = pane.columns > 0 && !bands?.columnWidth;
    if ((missingRow || missingColumn) && !warnings.includes(documentWarnings.xlsxFrozenPanes)) {
      warnings.push(documentWarnings.xlsxFrozenPanes);
    }
  }
}
