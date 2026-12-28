import { matchBalancedTags } from "../../../office-xml-balance.js";
import type { DocxLayoutPage, LayoutLine } from "../../docx-layout-types.js";
import type { DocxFootnote, DocxRun, DocxRunStyle } from "../../docx-types.js";
import { wrapRuns } from "../../docx-wrap.js";
import { getXmlAttr, matchTagBlocks } from "../../docx-xml.js";

/** A stretch of a note: paragraphs, or a table with its cells apart (#3418). */
type NoteBlock = { runs: DocxRun[] } | { widths: number[]; rows: DocxRun[][][] };

export type GridNote = DocxFootnote & { grid?: NoteBlock[] };

/** The part of a cell's sides a line of its row draws. */
interface CellEdge {
  x: number;
  width: number;
  top: boolean;
  bottom: boolean;
}

export type GridLine = LayoutLine & { noteCells?: CellEdge[] };

const CELL_PAD = 3.6;
const BORDER = { style: "single" as const, color: "#94a3b8", sizePt: 0.5 };

function columnWidths(table: string, columns: number): number[] {
  const grid = [...table.matchAll(/<w:gridCol\b[^>]*>/g)].map(
    ([tag]) => (Number(getXmlAttr(tag, "w:w")) || 0) / 20,
  );
  return grid.length >= columns && grid.every((w) => w > 0)
    ? grid
    : Array.from({ length: columns }, () => 1);
}

function readTable(table: string, read: (xml: string) => DocxRun[]): NoteBlock {
  const rows = matchTagBlocks(table, "w:tr").map((row) =>
    matchTagBlocks(row.body, "w:tc").map((cell) => read(cell.body)),
  );
  const columns = Math.max(1, ...rows.map((row) => row.length));
  return { widths: columnWidths(table, columns), rows };
}

/**
 * The blocks of a note that holds a table, and the same runs in reading order with the
 * separators the note text has; nothing for a note without one.
 */
export function readNoteGrid(
  body: string,
  read: (xml: string) => DocxRun[],
  separator: (text: string) => DocxRun,
): { grid: NoteBlock[]; runs: DocxRun[] } | undefined {
  const tables = matchBalancedTags(body, ["w:tbl"]);
  if (!tables.length) return undefined;
  const grid: NoteBlock[] = [];
  let at = 0;
  const text = (xml: string) => {
    const runs = read(xml);
    if (runs.length) grid.push({ runs });
  };
  for (const table of tables) {
    text(body.slice(at, table.start));
    grid.push(readTable(table.full, read));
    at = table.end;
  }
  text(body.slice(at));
  const joined = (block: NoteBlock) =>
    "runs" in block
      ? block.runs
      : block.rows.flatMap((row, r) => [
          ...(r ? [separator("\n")] : []),
          ...row.flatMap((cell, c) => (c ? [separator(" | "), ...cell] : cell)),
        ]);
  const runs = grid.flatMap((block, i) => [...(i ? [separator("\n")] : []), ...joined(block)]);
  return { grid, runs };
}

const line = (entry: { width: number; runs: LayoutLine["runs"] }, height: number): GridLine => ({
  x: 0,
  y: 0,
  width: entry.width,
  height,
  align: "left",
  runs: entry.runs,
});

function rowLines(cells: DocxRun[][], widths: number[], height: number): GridLine[] {
  const lefts = widths.map((_, i) => widths.slice(0, i).reduce((sum, w) => sum + w, 0));
  const wrapped = cells.map((runs, i) =>
    runs.length ? wrapRuns(runs, Math.max(1, (widths[i] ?? 0) - 2 * CELL_PAD)) : [],
  );
  const count = Math.max(1, ...wrapped.map((lines) => lines.length));
  return Array.from({ length: count }, (_, row) => {
    const runs = wrapped.flatMap((lines, i) =>
      (lines[row]?.runs ?? []).map((run) => ({ ...run, x: run.x + (lefts[i] ?? 0) + CELL_PAD })),
    );
    // Cells of one row are read with a space between them.
    const spaced = runs.flatMap((run, i) =>
      i && run.x > (runs[i - 1]?.x ?? 0) + (runs[i - 1]?.width ?? 0) + CELL_PAD
        ? [{ ...run, text: " ", width: 0 }, run]
        : [run],
    );
    const total = widths.reduce((sum, w) => sum + w, 0);
    const placed: GridLine = line({ width: total, runs: spaced }, height);
    placed.noteCells = widths.map((width, i) => ({
      x: lefts[i] ?? 0,
      width,
      top: row === 0,
      bottom: row === count - 1,
    }));
    return placed;
  });
}

/** The lines of a note with a table: its cells stand side by side, each wrapped to its column. */
export function wrapGridNote(
  grid: NoteBlock[],
  label: string,
  labelStyle: DocxRunStyle,
  width: number,
  height: number,
): GridLine[] {
  const head = { text: label, style: labelStyle };
  const out: GridLine[] = [];
  for (const [i, block] of grid.entries()) {
    if ("runs" in block) {
      const runs = i ? block.runs : [head, ...block.runs];
      out.push(...wrapRuns(runs, width).map((entry) => line(entry, height)));
      continue;
    }
    if (!i && label) out.push(...wrapRuns([head], width).map((entry) => line(entry, height)));
    const total = block.widths.reduce((sum, w) => sum + w, 0);
    const scale = block.widths[0] === 1 ? width / total : Math.min(1, width / total);
    const widths = block.widths.map((w) => w * scale);
    out.push(...block.rows.flatMap((row) => rowLines(row, widths, height)));
  }
  return out;
}

/** Draws the cell borders of a line of a note table where the line was put. */
export function pushNoteCells(page: DocxLayoutPage, placed: GridLine) {
  for (const cell of placed.noteCells ?? []) {
    page.paraBoxes ??= [];
    page.paraBoxes.push({
      x: placed.x + cell.x,
      y: placed.y,
      width: cell.width,
      height: placed.height,
      borders: {
        left: BORDER,
        right: BORDER,
        ...(cell.top ? { top: BORDER } : {}),
        ...(cell.bottom ? { bottom: BORDER } : {}),
      },
    });
  }
}
