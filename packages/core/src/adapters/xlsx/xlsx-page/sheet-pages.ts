import type { PageLink, TextSpan } from "../../../types.js";
import {
  computeSheetPageRanges,
  consumeXlsxLayoutWork,
  consumeXlsxPages,
  type XlsxLayoutBudget,
} from "../xlsx-caps.js";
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
import { repeatFrozenRowsOnScreenPages } from "./frozen-pane.js";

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
  selectionSpans?: TextSpan[];
  links: PageLink[] | null;
  fullText: string | null;
}

export function buildSheetPages(
  sheet: XlsxSheet,
  sheetIndex: number,
  layoutBudget: XlsxLayoutBudget,
  fontStack?: string,
): SheetPageState[] {
  const pageRanges = computeSheetPageRanges(sheet, layoutBudget, XLSX_MAX_ROWS_PER_PAGE);
  consumeXlsxPages(layoutBudget, pageRanges.length, sheet.name);
  const colLayout = computeXlsxColumnLayout(sheet, undefined, layoutBudget);
  const cellBuckets = bucketCellsByPageRanges(sheet.cells.values(), pageRanges);
  const linkOnly = sheet.linkOnlyCells;
  if (linkOnly) consumeXlsxLayoutWork(layoutBudget, linkOnly.length, sheet.name);
  const linkBuckets = linkOnly ? bucketCellsByPageRanges(linkOnly, pageRanges) : [];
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
      fontStack,
    );
    pages.push({
      sheet,
      sheetIndex,
      rowStart,
      rowEnd,
      bucketCells: linkBuckets[i]?.length ? bucketCells.concat(linkBuckets[i]) : bucketCells,
      width: layout.width,
      height: layout.height,
      colLayout,
      layout,
      spans: null,
      links: null,
      fullText: null,
    });
  }
  return repeatFrozenRowsOnScreenPages(splitPagesAtColumnBreaks(pages, layoutBudget));
}
