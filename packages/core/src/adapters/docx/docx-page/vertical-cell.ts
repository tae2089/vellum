import type { NormalizedRect, TextSpan } from "../../../types.js";
import { lineTextOffset } from "../docx-inline.js";
import type { DocxLayoutPage, LayoutCell, LayoutLine } from "../docx-layout-types.js";
import { estimateTextWidth } from "../docx-metrics.js";
import { isVerticalTextDirection } from "../docx-table-borders.js";
import type { PositionedRun } from "../docx-wrap.js";

const CELL_PAD = 6;

/** Where the text of a vertical cell starts and which quarter turn it takes. */
export function verticalFrame(cell: LayoutCell): { x: number; y: number; turn: 1 | -1 } {
  if (cell.textDirection === "btLr")
    return { x: cell.x + CELL_PAD, y: cell.y + cell.height - CELL_PAD, turn: -1 };
  const inset =
    cell.textDirection === "tbRl"
      ? cell.width - CELL_PAD
      : CELL_PAD + (cell.lines[0]?.height ?? 14);
  return { x: cell.x + inset, y: cell.y + CELL_PAD, turn: 1 };
}

/** The spans one cell line added to its page. */
export interface LineSpans {
  page: DocxLayoutPage;
  from: number;
  to: number;
}

/** A box of the unturned text, `along` the line and `across` it, on the page. */
function turned(
  cell: LayoutCell,
  page: DocxLayoutPage,
  along: [number, number],
  across: [number, number],
): NormalizedRect {
  const { x, y, turn } = verticalFrame(cell);
  const [u, length] = along;
  const [v, height] = across;
  return {
    left: (turn === 1 ? x - v - height : x + v) / page.width,
    top: (turn === 1 ? y + u : y - u - length) / page.height,
    width: height / page.width,
    height: length / page.height,
  };
}

/** One span per character: partial matches cannot be cut out of a turned box. */
function characterSpans(
  cell: LayoutCell,
  page: DocxLayoutPage,
  span: TextSpan,
  run: PositionedRun,
  across: [number, number],
): TextSpan[] {
  const out: TextSpan[] = [];
  let before = "";
  for (const char of span.text) {
    const start = estimateTextWidth(before, run.style);
    before += char;
    const length = estimateTextWidth(before, run.style) - start;
    const rect = turned(cell, page, [run.x + start, length], across);
    page.searchStyles?.set(rect, run.style);
    const charStart = span.charStart + before.length - char.length;
    out.push({ ...span, text: char, rect, charStart, charEnd: charStart + char.length });
  }
  return out;
}

function turnLine(cell: LayoutCell, line: LayoutLine, { page, from, to }: LineSpans) {
  const extra = lineTextOffset(line);
  const base = cell.lines[0]?.y ?? line.y;
  const across: [number, number] = [line.y - base + extra, Math.max(1, line.height - extra)];
  const runs = line.runs.filter((run) => !run.style.inline);
  const spans = page.spans.slice(from, to).flatMap((span, i) => {
    const run = runs[i];
    if (!run) return [span];
    // Links and bookmarks share this rectangle: turn it in place for the whole run.
    Object.assign(span.rect, turned(cell, page, [run.x, run.width], across));
    page.searchStyles?.delete(span.rect);
    return characterSpans(cell, page, span, run, across);
  });
  page.spans.splice(from, to - from, ...spans);
}

/** Moves the search, selection and link boxes of vertical cells onto the turned text (#2583). */
export function turnVerticalCells(
  pages: DocxLayoutPage[],
  recorded: Map<LayoutLine, LineSpans>,
): void {
  const work = pages.flatMap((page) =>
    page.cells
      .filter((cell) => isVerticalTextDirection(cell.textDirection))
      .flatMap((cell) => cell.lines.map((line) => ({ cell, line, at: recorded.get(line) }))),
  );
  // From the last line back, so that splitting one does not move the spans of those before it.
  for (const { cell, line, at } of work.sort((a, b) => (b.at?.from ?? 0) - (a.at?.from ?? 0)))
    if (at) turnLine(cell, line, at);
}
