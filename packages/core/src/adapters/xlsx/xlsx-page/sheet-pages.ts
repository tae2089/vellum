import type { PageLink, TextSpan } from "../../../types.js";
import { computeSheetPageRanges, consumeXlsxPages, type XlsxLayoutBudget } from "../xlsx-caps.js";
import {
  bucketCellsByPageRanges,
  bucketMergesByPageRanges,
  computeXlsxColumnLayout,
  type XlsxColumnLayout,
} from "../xlsx-layout.js";
import { splitPagesAtColumnBreaks } from "../xlsx-page-columns.js";
import {
  computeXlsxGridLayout,
  XLSX_MAX_ROWS_PER_PAGE,
  type XlsxGridLayout,
} from "../xlsx-renderer.js";
import type { XlsxCell, XlsxSheet } from "../xlsx-types.js";

export interface SheetPageState {
  sheet: XlsxSheet;
  sheetIndex: number;
  rowStart: number;
  rowEnd: number;
  bucketCells: XlsxCell[];
  width: number;
  height: number;
  colLayout: XlsxColumnLayout;
  layout: XlsxGridLayout | null;
  spans: TextSpan[] | null;
  links: PageLink[] | null;
  fullText: string | null;
}

export function buildSheetPages(
  sheet: XlsxSheet,
  sheetIndex: number,
  layoutBudget: XlsxLayoutBudget,
): SheetPageState[] {
  const pageRanges = computeSheetPageRanges(sheet, layoutBudget, XLSX_MAX_ROWS_PER_PAGE);
  consumeXlsxPages(layoutBudget, pageRanges.length, sheet.name);
  const colLayout = computeXlsxColumnLayout(sheet, undefined, layoutBudget);
  const cellBuckets = bucketCellsByPageRanges(sheet.cells, pageRanges);
  const mergeBuckets = bucketMergesByPageRanges(sheet.merges, pageRanges, sheet.name, layoutBudget);
  const pages: SheetPageState[] = [];
  for (let i = 0; i < pageRanges.length; i++) {
    const range = pageRanges[i];
    if (!range) continue;
    const [rowStart, rowEnd] = range;
    const bucketCells = cellBuckets[i] ?? [];
    const layout = computeXlsxGridLayout(
      sheet,
      rowStart,
      rowEnd,
      colLayout,
      bucketCells,
      mergeBuckets[i] ?? [],
      layoutBudget,
    );
    pages.push({
      sheet,
      sheetIndex,
      rowStart,
      rowEnd,
      bucketCells,
      width: layout.width,
      height: layout.height,
      colLayout,
      layout,
      spans: null,
      links: null,
      fullText: null,
    });
  }
  return splitPagesAtColumnBreaks(pages, layoutBudget);
}
