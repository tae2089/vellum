import type { ColumnState } from "../docx-columns.js";
import type { DocxLayoutPage, LayoutCell, LayoutLine } from "../docx-layout-types.js";
import type { DocxParagraph } from "../docx-types.js";

/** A line or a whole table, which moves between columns as one piece. */
interface Entry {
  column: number;
  gap: number;
  height: number;
  top: () => number;
  move: (dx: number, y: number) => void;
}

/** Where a table started, to tell afterwards what it added. */
export interface TableMark {
  page: DocxLayoutPage;
  column: number;
  cells: number;
  spans: number;
}

// Reuse measured line widths and heights. Only the last page of each text section
// is balanced; preceding pages keep the full-column pagination from normal flow.
export class ColumnBalance {
  private page?: DocxLayoutPage;
  private entries: Entry[] = [];
  private constrained = false;
  private readonly tableCells = new Set<LayoutCell>();

  private enter(st: ColumnState) {
    if (st.current === this.page) return;
    this.page = st.current;
    this.entries = [];
    this.constrained = false;
  }

  private add(st: ColumnState, y: number, entry: Omit<Entry, "column" | "gap">) {
    const prev = this.entries.at(-1);
    const top = prev?.column === st.columnIndex ? prev.top() + prev.height : st.sectionTopY;
    this.entries.push({ ...entry, column: st.columnIndex, gap: Math.max(0, y - top) });
  }

  record(st: ColumnState, line: LayoutLine, block: DocxParagraph) {
    if (st.columnCount < 2 || st.columns) return;
    this.enter(st);
    if (block.keepLines || block.keepNext || block.dropCap) this.constrained = true;
    const page = st.current;
    const span = page.spans.length;
    this.add(st, line.y, {
      height: line.height,
      top: () => line.y,
      move: (dx, y) => {
        line.x += dx;
        if (line.columnX !== undefined) line.columnX += dx;
        line.y = y;
        // Search spans and links share the original rect objects.
        for (const [i, run] of line.runs.entries()) {
          const rect = page.spans[span + i].rect;
          rect.left = (line.x + run.x) / page.width;
          rect.top = line.y / page.height;
        }
      },
    });
  }

  startTable(st: ColumnState): TableMark | undefined {
    if (st.columnCount < 2 || st.columns) return undefined;
    this.enter(st);
    const { current: page, columnIndex: column } = st;
    return { page, column, cells: page.cells.length, spans: page.spans.length };
  }

  /** A table that stayed in its column is balanced as one piece (#2901). */
  endTable(st: ColumnState, mark: TableMark | undefined) {
    if (!mark) return;
    const { page } = mark;
    if (st.current !== page || st.columnIndex !== mark.column) {
      this.constrained = true;
      return;
    }
    const cells = page.cells.slice(mark.cells);
    if (!cells.length) return;
    for (const cell of cells) this.tableCells.add(cell);
    const rects = page.spans.slice(mark.spans).map((span) => span.rect);
    let top = Math.min(...cells.map((cell) => cell.y));
    this.add(st, top, {
      height: Math.max(...cells.map((cell) => cell.y + cell.height)) - top,
      top: () => top,
      move: (dx, y) => {
        const dy = y - top;
        for (const cell of cells) {
          cell.x += dx;
          cell.y += dy;
          for (const line of cell.lines) {
            line.x += dx;
            line.y += dy;
          }
        }
        for (const rect of rects) {
          rect.left += dx / page.width;
          rect.top += dy / page.height;
        }
        top = y;
      },
    });
  }

  finish(st: ColumnState) {
    const page = this.page;
    const entries = this.entries;
    this.page = undefined;
    this.entries = [];
    if (!page || page !== st.current || entries.length < 2 || this.constrained) return;
    // A floating object or decorated paragraph must move together with its text.
    // Those above the section stay where they are and do not matter (#2901).
    if (this.hasObjectsBelow(page, st.sectionTopY)) return;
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
    const trailing = last ? Math.max(0, st.y - last.top() - last.height) : 0;
    let bottom = st.sectionTopY;
    pack(entries, hi, (entry, col, y) => {
      entry.move((col - entry.column) * (st.columnWidth + st.columnGap), st.sectionTopY + y);
      bottom = Math.max(bottom, st.sectionTopY + y + entry.height);
    });
    st.sectionMaxY = bottom + trailing;
    st.y = st.sectionMaxY;
  }

  private hasObjectsBelow(page: DocxLayoutPage, top: number): boolean {
    const loose = page.cells.filter((cell) => !this.tableCells.has(cell));
    const lists = [loose, page.frameRects, page.images, page.shapes, page.charts, page.paraBoxes];
    return lists.some((list) => list?.some((item) => item.y + item.height > top + 0.5));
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
    if (gap + entry.height > height) return Number.POSITIVE_INFINITY;
    if (y + gap + entry.height > height) {
      col++;
      y = 0;
      // Paragraph spacing does not push down the top of a new column (#2902).
      gap = 0;
    }
    position?.(entry, col, y + gap);
    y += gap + entry.height;
  }
  return col + 1;
}
