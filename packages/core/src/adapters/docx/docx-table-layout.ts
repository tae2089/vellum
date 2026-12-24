import type { LayoutCell, LayoutLine } from "./docx-layout.js";
import type { DocxParagraph, DocxTable } from "./docx-types.js";

function computeColWidths(table: DocxTable, contentWidth: number): number[] {
  const totalCols = Math.max(
    table.colWidths.length,
    ...table.rows.map((r) => r.reduce((s, c) => s + c.colSpan, 0)),
    1,
  );
  if (table.colWidths.length === totalCols) {
    const sum = table.colWidths.reduce((s, w) => s + w, 0);
    const scale = sum > contentWidth ? contentWidth / sum : 1;
    return table.colWidths.map((w) => w * scale);
  }
  return Array.from({ length: totalCols }, () => contentWidth / totalCols);
}

interface PendingRow {
  rowHeight: number;
  cells: Array<{
    colStart: number;
    colSpan: number;
    startX: number;
    spanW: number;
    shading?: string;
    vMerge?: "restart" | "continue";
    lines: LayoutLine[];
  }>;
}

export interface TableLayoutCallbacks {
  startX: number;
  contentWidth: number;
  marginTop: number;
  bottomLimit: number;
  getY: () => number;
  setY: (y: number) => void;
  newPage: () => void;
  pushCell: (cell: LayoutCell) => void;
  recordLines: (lines: LayoutLine[]) => void;
  layoutParagraph: (
    para: DocxParagraph,
    x: number,
    y: number,
    maxWidth: number,
  ) => { lines: LayoutLine[]; totalHeight: number };
}

export function layoutDocxTable(table: DocxTable, cb: TableLayoutCallbacks): void {
  const colWidths = computeColWidths(table, cb.contentWidth);
  const cellPad = 6;
  const rows: PendingRow[] = table.rows.map((row) => {
    let colIdx = 0;
    const cells = row.map((cell) => {
      const colStart = colIdx;
      const spanW = colWidths.slice(colIdx, colIdx + cell.colSpan).reduce((s, w) => s + w, 0);
      const startX = cb.startX + colWidths.slice(0, colIdx).reduce((s, w) => s + w, 0);
      colIdx += cell.colSpan;
      let cy = cellPad;
      const lines: LayoutLine[] = [];
      if (cell.vMerge !== "continue") {
        for (const para of cell.paragraphs) {
          const laid = cb.layoutParagraph(para, startX + cellPad, cy, spanW - cellPad * 2);
          lines.push(...laid.lines);
          cy += laid.totalHeight;
        }
      }
      return {
        colStart,
        colSpan: cell.colSpan,
        startX,
        spanW,
        shading: cell.shading,
        vMerge: cell.vMerge,
        lines,
        height: Math.max(22, cy + cellPad),
      };
    });
    return { rowHeight: Math.max(...cells.map((c) => c.height), 22), cells };
  });

  const activeVMerge = new Map<number, LayoutCell>();
  for (const row of rows) {
    if (cb.getY() + row.rowHeight > cb.bottomLimit && cb.getY() > cb.marginTop) {
      cb.newPage();
      activeVMerge.clear();
    }
    const y = cb.getY();
    for (const c of row.cells) {
      if (c.vMerge === "continue") {
        const owner = activeVMerge.get(c.colStart);
        if (owner) owner.height += row.rowHeight;
        continue;
      }
      const positionedLines = c.lines.map((l) => ({ ...l, y: y + l.y }));
      const layoutCell: LayoutCell = {
        x: c.startX,
        y,
        width: c.spanW,
        height: row.rowHeight,
        shading: c.shading,
        lines: positionedLines,
      };
      cb.pushCell(layoutCell);
      cb.recordLines(positionedLines);
      if (c.vMerge === "restart") activeVMerge.set(c.colStart, layoutCell);
      else activeVMerge.delete(c.colStart);
    }
    cb.setY(y + row.rowHeight);
  }
  cb.setY(cb.getY() + 8);
}
