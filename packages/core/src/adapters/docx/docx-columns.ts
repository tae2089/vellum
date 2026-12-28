import type { DocxLayoutPage, LayoutLine } from "./docx-layout-types.js";
import type { DocxPageSetup, DocxParagraph } from "./docx-types.js";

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

interface ColumnState {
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

interface Entry {
  line: LayoutLine;
  column: number;
  span: number;
  gap: number;
}

function hasObjectsBelow(page: DocxLayoutPage, top: number): boolean {
  const lists = [
    page.cells,
    page.frameRects,
    page.images,
    page.shapes,
    page.charts,
    page.paraBoxes,
  ];
  return lists.some((list) => list?.some((item) => item.y + item.height > top + 0.5));
}

// Reuse measured line widths and heights. Only the last page of each text section
// is balanced; preceding pages keep the full-column pagination from normal flow.
export class ColumnBalance {
  private page?: DocxLayoutPage;
  private entries: Entry[] = [];
  private constrained = false;

  record(st: ColumnState, line: LayoutLine, block: DocxParagraph) {
    if (st.columnCount < 2 || st.columns) return;
    if (st.current !== this.page) {
      this.page = st.current;
      this.entries = [];
      this.constrained = false;
    }
    if (block.keepLines || block.keepNext || block.dropCap) this.constrained = true;
    const prev = this.entries.at(-1);
    const top = prev?.column === st.columnIndex ? prev.line.y + prev.line.height : st.sectionTopY;
    this.entries.push({
      line,
      column: st.columnIndex,
      span: st.current.spans.length,
      gap: Math.max(0, line.y - top),
    });
  }

  finish(st: ColumnState) {
    const page = this.page;
    const entries = this.entries;
    this.page = undefined;
    this.entries = [];
    if (!page || page !== st.current || entries.length < 2 || this.constrained) return;
    // A table, floating object or decorated paragraph must move together with its text.
    // Those above the section stay where they are and do not matter (#2901).
    if (hasObjectsBelow(page, st.sectionTopY)) return;
    const limit = st.bottomLimit - st.sectionTopY;
    if (limit <= 0 || pack(entries, limit) > st.columnCount) return;
    let lo = 0,
      hi = limit;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (pack(entries, mid) > st.columnCount) lo = mid;
      else hi = mid;
    }
    const last = entries.at(-1);
    const trailing = last ? Math.max(0, st.y - last.line.y - last.line.height) : 0;
    let bottom = st.sectionTopY;
    pack(entries, hi, (entry, col, y) => {
      const line = entry.line;
      const shift = (col - entry.column) * (st.columnWidth + st.columnGap);
      line.x += shift;
      if (line.columnX !== undefined) line.columnX += shift;
      line.y = st.sectionTopY + y;
      bottom = Math.max(bottom, line.y + line.height);
      // Search spans and links share the original rect objects.
      for (const [i, run] of line.runs.entries()) {
        const rect = page.spans[entry.span + i].rect;
        rect.left = (line.x + run.x) / page.width;
        rect.top = line.y / page.height;
      }
    });
    st.sectionMaxY = bottom + trailing;
    st.y = st.sectionMaxY;
  }
}

function pack(
  entries: Entry[],
  height: number,
  position?: (entry: Entry, col: number, y: number) => void,
) {
  let col = 0,
    y = 0;
  for (const entry of entries) {
    let { gap } = entry;
    if (gap + entry.line.height > height) return Number.POSITIVE_INFINITY;
    if (y + gap + entry.line.height > height) {
      col++;
      y = 0;
      // Paragraph spacing does not push down the top of a new column (#2902).
      gap = 0;
    }
    position?.(entry, col, y + gap);
    y += gap + entry.line.height;
  }
  return col + 1;
}
