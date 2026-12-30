import type { PageLink } from "../../types.js";
import { isSafeExternalUrl } from "../../url-policy.js";
import { resolveXlsxCellRect, type XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxCell } from "./xlsx-types.js";

interface LinkPage {
  sheetIndex: number;
  printAreaIndex?: number;
  rowStart: number;
  rowEnd: number;
  layout: XlsxGridLayout | null;
}

function normalized(layout: XlsxGridLayout, row: number, col: number) {
  const key = `${row}:${col}`;
  if (col >= layout.colWidths.length || layout.hiddenCells.has(key)) return;
  const { x, y, w, h } = resolveXlsxCellRect(layout, row, col, layout.mergeByOrigin.get(key));
  if (w <= 0 || h <= 0) return;
  return {
    left: x / layout.width,
    top: y / layout.height,
    width: w / layout.width,
    height: h / layout.height,
  };
}

/** First page of a sheet, or the first one that reaches `row`. Page heights may vary. */
function firstPage(pages: readonly LinkPage[], sheet: number, row?: number): number {
  let lo = 0;
  let hi = pages.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const page = pages[mid];
    if (!page) break;
    const before =
      page.sheetIndex < sheet ||
      (page.sheetIndex === sheet && row !== undefined && page.rowEnd <= row);
    if (before) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Finds the page that shows a cell in a sheet that is split at column breaks. */
function columnPage(pages: readonly LinkPage[], sheet: number, row: number, col: number): number {
  for (let i = firstPage(pages, sheet); pages[i]?.sheetIndex === sheet; i++) {
    const page = pages[i];
    const [start, end] = page?.layout?.visibleCols ?? [0, 0];
    if (!page) continue;
    if (page.printAreaIndex !== undefined) {
      if (row >= page.rowStart && row < page.rowEnd && col >= start && col < end) return i;
    } else {
      const lastColumns = end === page.layout?.colWidths.length;
      if (page.rowEnd > row && col >= start && (col < end || lastColumns)) return i;
    }
  }
  return pages.length;
}

function destination(cell: XlsxCell, pages: readonly LinkPage[]) {
  const sheet = cell.hyperlinkSheetIndex;
  if (sheet === undefined) return;
  const target = cell.hyperlinkCell;
  const split = target && pages[firstPage(pages, sheet)]?.layout?.visibleCols;
  const index = split
    ? columnPage(pages, sheet, target.row, target.col)
    : firstPage(pages, sheet, target?.row);
  const page = pages[index];
  if (!page || page.sheetIndex !== sheet) return;
  if (!target || !page.layout || target.row < page.rowStart) return { destPageIndex: index };
  const destRect = normalized(page.layout, target.row, target.col);
  return { destPageIndex: index, destRect };
}

export function buildXlsxPageLinks(
  layout: XlsxGridLayout,
  cells: readonly XlsxCell[],
  pageIndex: number,
  pages: readonly LinkPage[],
): PageLink[] {
  const links: PageLink[] = [];
  for (const cell of cells) {
    const dest = destination(cell, pages);
    const uri = dest ? null : (cell.hyperlink ?? null);
    if (!dest && (!uri || !isSafeExternalUrl(uri))) continue;
    const rect = normalized(layout, cell.row, cell.col);
    if (!rect) continue;
    links.push({
      id: `xlsx-link-${pageIndex}-${links.length}`,
      pageIndex,
      rect,
      uri,
      destPageIndex: null,
      ...(cell.hyperlinkTooltip ? { tooltip: cell.hyperlinkTooltip } : {}),
      ...dest,
    });
  }
  return links;
}
