import { documentWarnings } from "../../../document-warnings.js";
import type { PageInfo } from "../../../types.js";
import { XLSX_BANNER_H } from "../xlsx-renderer.js";
import type { SheetPageState } from "./sheet-pages.js";

type FrozenPage = NonNullable<PageInfo["xlsxFrozenPane"]>;

const sum = (values: readonly number[], count: number) =>
  values.slice(0, count).reduce((total, value) => total + value, 0);

/** Use the measured screen grid, including sheet headings and zero-height hidden cells. */
export function frozenPaneOnPage(page: SheetPageState, info: PageInfo): FrozenPage | undefined {
  const { layout, sheet } = page;
  const pane = sheet.frozenPane;
  if (!pane || !layout || sheet.chartSheet) return undefined;
  const [firstCol, lastCol] = layout.visibleCols ?? [0, layout.colWidths.length];
  const rowHeight =
    pane.rows > 0 && layout.rowStart === 0 && pane.rows <= layout.rowHeights.length
      ? XLSX_BANNER_H + layout.colHeaderH + sum(layout.rowHeights, pane.rows)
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
