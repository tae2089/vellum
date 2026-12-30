import { documentWarnings } from "../../../document-warnings.js";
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
import { splitPagesAtColumnBreaks, type XlsxColumnWindow } from "../xlsx-page-columns.js";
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
  printAreaIndex?: number;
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

function buildPageGroup(
  sheet: XlsxSheet,
  sheetIndex: number,
  layoutBudget: XlsxLayoutBudget,
  fontStack?: string,
  area?: { layout: XlsxColumnLayout; columns: XlsxColumnWindow },
): SheetPageState[] {
  const pageRanges = computeSheetPageRanges(sheet, layoutBudget, XLSX_MAX_ROWS_PER_PAGE);
  consumeXlsxPages(layoutBudget, pageRanges.length, sheet.name);
  const colLayout = area?.layout ?? computeXlsxColumnLayout(sheet, undefined, layoutBudget);
  const columns = area?.columns;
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
    const inside = (cell: XlsxCell) =>
      !columns || (cell.col >= columns[0] && cell.col < columns[1]);
    const cells = cellBuckets[i] ?? [];
    const bucketCells = columns ? cells.filter(inside) : cells;
    const linkCells = linkBuckets[i] ?? [];
    const links = columns ? linkCells.filter(inside) : linkCells;
    const rowMerges = mergeBuckets[i] ?? [];
    const merges = columns
      ? rowMerges.filter((merge) => merge.endCol >= columns[0] && merge.startCol < columns[1])
      : rowMerges;
    const layout = computeXlsxGridLayout(
      sheet,
      rowStart,
      rowEnd,
      colLayout,
      bucketCells,
      merges,
      layoutBudget,
      fontStack,
    );
    pages.push({
      sheet,
      sheetIndex,
      rowStart,
      rowEnd,
      bucketCells: links.length ? bucketCells.concat(links) : bucketCells,
      width: layout.width,
      height: layout.height,
      colLayout,
      layout,
      spans: null,
      links: null,
      fullText: null,
    });
  }
  return repeatFrozenRowsOnScreenPages(splitPagesAtColumnBreaks(pages, layoutBudget, columns));
}

export function buildSheetPages(
  sheet: XlsxSheet,
  sheetIndex: number,
  layoutBudget: XlsxLayoutBudget,
  fontStack?: string,
  warnings?: string[],
): SheetPageState[] {
  const areas = sheet.printSettings?.areas;
  if (!areas?.length) return buildPageGroup(sheet, sheetIndex, layoutBudget, fontStack);

  const colLayout = computeXlsxColumnLayout(sheet, undefined, layoutBudget);
  const pages: SheetPageState[] = [];
  const measuredColumns = colLayout.colWidths.length;
  const measuredRows = Math.max(1, sheet.rows);
  const warnOmittedArea = () => {
    if (warnings && !warnings.includes(documentWarnings.xlsxPrintAreaOmitted)) {
      warnings.push(documentWarnings.xlsxPrintAreaOmitted);
    }
  };

  for (const [printAreaIndex, area] of areas.entries()) {
    const [startRow, endRow] = area.rows ?? [0, measuredRows - 1];
    const [startCol, endCol] = area.cols ?? [0, measuredColumns - 1];
    const end = Math.min(endCol + 1, measuredColumns);
    if (startRow >= measuredRows || startCol >= end) {
      warnOmittedArea();
      continue;
    }
    if (colLayout.truncatedCols && (!area.cols || endCol >= measuredColumns)) warnOmittedArea();
    // Each rectangle runs the existing row bucketing independently, including overlapping rows.
    consumeXlsxLayoutWork(layoutBudget, sheet.cells.size + sheet.merges.length, sheet.name);
    const scoped: XlsxSheet = {
      ...sheet,
      printArea: { startRow, endRow, startCol, endCol },
      printSettings: { ...sheet.printSettings, cols: [startCol, end - 1] },
    };
    for (const page of buildPageGroup(scoped, sheetIndex, layoutBudget, fontStack, {
      layout: colLayout,
      columns: [startCol, end],
    })) {
      page.printAreaIndex = printAreaIndex;
      pages.push(page);
    }
  }
  return pages;
}
