import { consumeXlsxLayoutWork, consumeXlsxPages, type XlsxLayoutBudget } from "./xlsx-caps.js";
import type { XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

/** Column range of a page: first column, and the column after the last one. */
export type XlsxColumnWindow = [start: number, end: number];

/** Left and right edge of a run of columns, in layout coordinates. */
export function columnExtent(
  layout: Pick<XlsxGridLayout, "colXs" | "colWidths">,
  [start, end]: XlsxColumnWindow,
): [left: number, right: number] {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (let c = start; c < Math.min(end, layout.colWidths.length); c++) {
    const x = layout.colXs[c] ?? 0;
    left = Math.min(left, x);
    right = Math.max(right, x + (layout.colWidths[c] ?? 0));
  }
  return left <= right ? [left, right] : [0, 0];
}

function columnWindows(
  sheet: XlsxSheet,
  colCount: number,
  bounds?: XlsxColumnWindow,
): XlsxColumnWindow[] {
  const [first, last] = sheet.printSettings?.cols ?? [0, colCount - 1];
  const [start, end] = bounds ?? [0, colCount];
  const breaks = (sheet.manualColBreaks ?? []).filter(
    (b) => b > first && b <= last && b > start && b < end,
  );
  const edges = [start, ...breaks, end];
  return edges.slice(1).map((end, i) => [edges[i] ?? 0, end]);
}

/** Moves the columns of a window to where a page starts. Columns outside keep their size. */
function windowLayout(
  layout: XlsxGridLayout,
  window: XlsxColumnWindow,
  rightToLeft: boolean,
): { layout: XlsxGridLayout; shift: number } {
  const [left, right] = columnExtent(layout, window);
  const width = Math.max(842, layout.rowHeaderW + (right - left) + 16);
  const rowHeaderX = rightToLeft ? width - layout.rowHeaderW : 0;
  const shift = rightToLeft ? rowHeaderX - right : layout.rowHeaderW - left;
  return {
    shift,
    layout: {
      ...layout,
      width,
      rowHeaderX,
      colXs: layout.colXs.map((x) => x + shift),
      visibleCols: window,
    },
  };
}

interface Anchored {
  fromCol: number;
  toCol: number;
  absX?: number;
  widthPx?: number;
}

/** Keeps only the objects that reach into the window, so each page lists its own text and links. */
function windowSheet(
  sheet: XlsxSheet,
  [start, end]: XlsxColumnWindow,
  layout: XlsxGridLayout,
  shift: number,
  crop: boolean,
): XlsxSheet {
  const last = !crop && end >= layout.colWidths.length;
  const [left, right] = crop ? columnExtent(layout, [start, end]) : [0, layout.width];
  const inside = <T extends Anchored>(items: readonly T[] | undefined): T[] | undefined =>
    items
      ?.map((o) => (o.absX === undefined ? o : { ...o, absX: o.absX + shift }))
      .filter((o) =>
        o.absX === undefined
          ? o.toCol >= start && (last || o.fromCol < end)
          : o.absX + (o.widthPx ?? 0) > left && o.absX < right,
      );
  return {
    ...sheet,
    charts: inside(sheet.charts),
    images: inside(sheet.images),
    shapes: inside(sheet.shapes),
    controls: inside(sheet.controls),
    sparklines: sheet.sparklines?.filter((s) => s.col >= start && s.col < end),
  };
}

interface ColumnPage {
  sheet: XlsxSheet;
  bucketCells: XlsxCell[];
  width: number;
  layout: XlsxGridLayout | null;
}

/** Splits the row pages of one sheet at its manual column breaks (#2551). */
export function splitPagesAtColumnBreaks<P extends ColumnPage>(
  pages: P[],
  budget: XlsxLayoutBudget,
  bounds?: XlsxColumnWindow,
): P[] {
  const sheet = pages[0]?.sheet;
  const firstLayout = pages[0]?.layout;
  if (!sheet || !firstLayout || (!sheet.manualColBreaks && !bounds)) return pages;
  const windows = columnWindows(sheet, firstLayout.colWidths.length, bounds);
  if (windows.length < 2 && !bounds) return pages;
  consumeXlsxPages(budget, pages.length * (windows.length - 1), sheet.name);
  if (bounds)
    consumeXlsxLayoutWork(budget, firstLayout.colWidths.length * windows.length, sheet.name);

  const rightToLeft = Boolean(sheet.rightToLeft);
  const byWindow = windows.map((window) => {
    const { layout, shift } = windowLayout(firstLayout, window, rightToLeft);
    const { width, rowHeaderX, colXs, visibleCols } = layout;
    const ownSheet = windowSheet(sheet, window, layout, shift, Boolean(bounds));
    return pages.map((page) => ({
      ...page,
      sheet: ownSheet,
      width,
      bucketCells: page.bucketCells.filter((c) => c.col >= window[0] && c.col < window[1]),
      layout: page.layout && { ...page.layout, width, rowHeaderX, colXs, visibleCols },
    }));
  });
  if (!sheet.printSettings?.overThenDown) return byWindow.flat();
  return pages.flatMap((_, row) => byWindow.flatMap((column) => column[row] ?? []));
}
