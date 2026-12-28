import type { PrintPageInfo } from "../../../types.js";
import { measureXlsxPrintWidth } from "../xlsx-print-page.js";
import type { XlsxGridLayout } from "../xlsx-renderer.js";
import type { XlsxSheet } from "../xlsx-types.js";

export type XlsxPrintRows = readonly [start: number, end: number];

export interface XlsxPaperLayout {
  width: number;
  height: number;
  contentScale: number;
  rows: XlsxPrintRows;
}

export interface XlsxPaperPage {
  info: PrintPageInfo;
  paper: XlsxPaperLayout;
}

// US Letter in CSS pixels at 96 DPI. The print render scale is independent of this geometry.
const LETTER_SHORT = 816;
const LETTER_LONG = 1056;

/**
 * Partition measured grid rows for paper. A break at a screen page boundary keeps every paper
 * page tied to exactly one source page, including for annotations and selected-page printing.
 */
export function paginateXlsxForPrint(
  pages: readonly { sheet: XlsxSheet; layout: XlsxGridLayout | null }[],
): XlsxPaperPage[] {
  const printPages: XlsxPaperPage[] = [];
  for (const [sourcePageIndex, { sheet, layout }] of pages.entries()) {
    if (!layout) continue;
    const contentWidth = measureXlsxPrintWidth(sheet, layout);
    const orientation = sheet.printSettings?.orientation;
    const landscape = orientation ? orientation === "landscape" : contentWidth > LETTER_SHORT;
    const width = landscape ? LETTER_LONG : LETTER_SHORT;
    const height = landscape ? LETTER_SHORT : LETTER_LONG;
    const contentScale = Math.min(1, width / contentWidth);
    const limit = height / contentScale - (sheet.printSettings?.headings ? 26 : 0) - 26;
    let start = layout.rowStart;
    let used = 0;
    const emit = (end: number) => {
      printPages.push({
        info: { pageIndex: printPages.length, sourcePageIndex, width, height, rotation: 0 },
        paper: { width, height, contentScale, rows: [start, end] },
      });
      start = end;
      used = 0;
    };
    for (let row = start; row < layout.rowEnd; row++) {
      const size = layout.rowHeights[row - layout.rowStart] ?? 0;
      if (row > start && size > 0 && used > 0 && used + size > limit) emit(row);
      used += size;
    }
    emit(layout.rowEnd);
  }
  return printPages;
}
