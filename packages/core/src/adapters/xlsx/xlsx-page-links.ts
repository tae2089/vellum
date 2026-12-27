import type { PageLink } from "../../types.js";
import { isSafeExternalUrl } from "../../url-policy.js";
import { resolveXlsxCellRect, type XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxCell } from "./xlsx-types.js";

interface LinkPage {
  sheetIndex: number;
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

function destination(cell: XlsxCell, pages: readonly LinkPage[]) {
  const sheet = cell.hyperlinkSheetIndex;
  if (sheet === undefined) return;
  const target = cell.hyperlinkCell;
  // Paginated sheets may have variable page sizes or manual breaks.
  let lo = 0,
    hi = pages.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const page = pages[mid];
    if (!page) return;
    if (
      page.sheetIndex < sheet ||
      (page.sheetIndex === sheet && target && page.rowEnd <= target.row)
    )
      lo = mid + 1;
    else hi = mid;
  }
  const page = pages[lo];
  if (!page || page.sheetIndex !== sheet) return;
  if (!target || !page.layout || target.row < page.rowStart) return { destPageIndex: lo };
  const destRect = normalized(page.layout, target.row, target.col);
  return { destPageIndex: lo, destRect };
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
      ...dest,
    });
  }
  return links;
}
