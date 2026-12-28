import type { DocxLayoutPage, LayoutLine } from "./docx-layout-types.js";
import type { DocxPageSetup, DocxParagraph } from "./docx-types.js";

export function columnGeometry(setup: DocxPageSetup, contentWidth: number) {
  const columnCount = Math.max(1, Math.min(setup.columnCount ?? 1, Math.floor(contentWidth / 80)));
  const columnGap =
    columnCount === 1
      ? 0
      : Math.min(setup.columnGap ?? 18, (contentWidth - 80 * columnCount) / (columnCount - 1));
  const columnWidth = (contentWidth - (columnCount - 1) * columnGap) / columnCount;
  return { columnCount, columnGap, columnWidth };
}

interface ColumnState {
  current: DocxLayoutPage;
  columnIndex: number;
  columnWidth: number;
  columnCount: number;
  columnGap: number;
  sectionTopY: number;
  sectionMaxY: number;
  bottomLimit: number;
  y: number;
}

interface Entry {
  line: LayoutLine;
  column: number;
  span: number;
  gap: number;
}

// Reuse measured line widths and heights. Only the last page of each text section
// is balanced; preceding pages keep the full-column pagination from normal flow.
export class ColumnBalance {
  private page?: DocxLayoutPage;
  private entries: Entry[] = [];
  private constrained = false;

  record(st: ColumnState, line: LayoutLine, block: DocxParagraph) {
    if (st.columnCount < 2) return;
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
    if (
      page.cells.length ||
      page.frameRects?.length ||
      page.images.length ||
      page.shapes.length ||
      page.charts?.length ||
      page.paraBoxes?.length
    )
      return;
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
      line.x += (col - entry.column) * (st.columnWidth + st.columnGap);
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
