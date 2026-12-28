import type { DocxLayoutPage } from "./docx-layout-types.js";
import type { DocxPageSetup } from "./docx-types.js";

// Parsed by `docx-xml`; only set for `w:equalWidth="0"` sections.
type ColumnSetup = DocxPageSetup & { columns?: Array<{ width: number; space: number }> };

interface Column {
  left: number;
  width: number;
}

/** Unequal columns, shrunk to fit when they are wider than the text area (#2900). */
function unequalColumns(setup: ColumnSetup, contentWidth: number): Column[] | undefined {
  const list = setup.columns;
  if (!list || list.length < 2) return undefined;
  const total = list.reduce((sum, c, i) => sum + c.width + (i < list.length - 1 ? c.space : 0), 0);
  const scale = Math.min(1, contentWidth / total);
  let left = 0;
  return list.map(({ width, space }) => {
    const column = { left, width: width * scale };
    left += (width + space) * scale;
    return column;
  });
}

export function columnGeometry(setup: DocxPageSetup, contentWidth: number) {
  const columns = unequalColumns(setup, contentWidth);
  const columnCount =
    columns?.length ?? Math.max(1, Math.min(setup.columnCount ?? 1, Math.floor(contentWidth / 80)));
  const columnGap =
    columnCount === 1
      ? 0
      : Math.min(setup.columnGap ?? 18, (contentWidth - 80 * columnCount) / (columnCount - 1));
  const columnWidth =
    columns?.[0]?.width ?? (contentWidth - (columnCount - 1) * columnGap) / columnCount;
  return { columns, columnCount, columnGap, columnWidth };
}

interface ColumnPosition {
  columns?: Column[];
  columnIndex: number;
  columnWidth: number;
  columnGap: number;
  marginLeft: number;
}

export function columnLeft(st: ColumnPosition): number {
  const column = st.columns?.[st.columnIndex];
  return st.marginLeft + (column?.left ?? st.columnIndex * (st.columnWidth + st.columnGap));
}

/** Moves to a column and takes over its width. */
export function enterColumn(st: ColumnPosition, index: number): void {
  st.columnIndex = index;
  st.columnWidth = st.columns?.[index]?.width ?? st.columnWidth;
}

export interface ColumnState {
  current: DocxLayoutPage;
  columnIndex: number;
  columnWidth: number;
  columns?: Column[];
  columnCount: number;
  columnGap: number;
  sectionTopY: number;
  sectionMaxY: number;
  bottomLimit: number;
  y: number;
}

// Parsed by `docx-xml` from `w:cols w:sep`.
type RuleSetup = DocxPageSetup & { columnSeparator?: boolean };

/**
 * Records the separators of the section part on the current page, then closes that part so a
 * page change right after a section break does not record it again (#2899).
 */
export function addColumnRules(st: ColumnState & ColumnPosition & { pageSetup: RuleSetup }): void {
  const top = st.sectionTopY;
  st.sectionTopY = Number.POSITIVE_INFINITY;
  if (!st.pageSetup.columnSeparator || st.columnCount < 2) return;
  const lines = st.current.lines.filter((line) => line.y >= top - 0.5);
  const bottom = Math.max(top, ...lines.map((line) => line.y + line.height));
  for (let i = 0; i + 1 < st.columnCount; i++) {
    const here = columnLeft({ ...st, columnIndex: i });
    const next = columnLeft({ ...st, columnIndex: i + 1 });
    // Like Word, only between columns that both hold text.
    if (!lines.some((line) => line.x >= next - 0.5)) break;
    const end = here + (st.columns?.[i]?.width ?? st.columnWidth);
    st.current.columnRules ??= [];
    st.current.columnRules.push({ x: (end + next) / 2, top, bottom });
  }
}

export { ColumnBalance } from "./docx-page/column-balance.js";
