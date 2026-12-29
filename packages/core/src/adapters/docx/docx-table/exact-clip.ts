import type { DocxLayoutPage, LayoutClip, LayoutLine } from "../docx-layout-types.js";
import { lineTextAscent } from "../docx-para/line-vertical.js";
import { isVerticalTextDirection } from "../docx-table-borders.js";
import type { PendingCell, PendingRow, PositionedCellMedia } from "../docx-table-emit.js";
import { isFloatingMedia } from "./cell-float.js";

/** A line of a cut-off cell; drawings inside it are cut off the same way (#3486). */
export type ClippedLine = LayoutLine & { clip?: LayoutClip };

/** Below this share of a line box only empty leading would show. */
const VISIBLE_SHARE = 0.25;

/** The room a tall font leaves above its letters (#3903). */
function emptyTop(line: LayoutLine): number {
  const font = Math.max(1, ...line.runs.map((run) => run.style.fontSize));
  const ascent = line.baseline ?? lineTextAscent(line);
  return Math.max(0, ascent - font * 0.85);
}

/** The part both areas cover. */
function overlap(box: LayoutClip, other: LayoutClip | undefined): LayoutClip {
  if (!other) return box;
  const x = Math.max(box.x, other.x);
  const y = Math.max(box.y, other.y);
  const width = Math.max(0, Math.min(box.x + box.width, other.x + other.width) - x);
  const height = Math.max(0, Math.min(box.y + box.height, other.y + other.height) - y);
  return { x, y, width, height };
}

/** A picture, shape or chart in the text flow that runs past the row is cut at it (#3486). */
function clipMedia(item: PositionedCellMedia, box: LayoutClip): PositionedCellMedia {
  if (isFloatingMedia(item.block) || item.relY + item.height <= box.height + 0.01) return item;
  return { ...item, clip: overlap(box, item.clip) };
}

function clipCell(cell: PendingCell, height: number): void {
  if (isVerticalTextDirection(cell.textDirection)) return;
  const overflows = cell.lines.some((line) => line.y + line.height > height + 0.01);
  // A line holding a drawing shows something as soon as it starts inside the row.
  cell.lines = cell.lines.filter((line) => {
    const drawn = line.runs.some((run) => run.style.inline);
    return line.y + (drawn ? 0 : emptyTop(line) + line.height * VISIBLE_SHARE) < height;
  });
  const box = { x: cell.startX, y: 0, width: cell.spanW, height };
  // A floating drawing may hang below its row; it is not dropped for that.
  cell.media = cell.media
    .filter((item) => isFloatingMedia(item.block) || item.relY < height)
    .map((item) => clipMedia(item, box));
  if (cell.nested) {
    cell.nested = cell.nested
      .filter((nested) => nested.y < height)
      .map((nested) => ({
        ...nested,
        height: Math.min(nested.height, height - nested.y),
        ...(overflows ? { clipContent: true } : {}),
      }));
  }
  // A line that crosses the edge stays, searchable, and is cut off when drawn.
  if (overflows) {
    cell.clipContent = true;
    cell.clipHeight = height;
  }
}

/** The height a cell may draw in: its row, or every row it is merged over. */
function cellHeight(rows: readonly PendingRow[], r: number, cell: PendingCell): number {
  let height = rows[r]?.rowHeight ?? 0;
  if (cell.vMerge !== "restart") return height;
  for (let next = r + 1; next < rows.length; next++) {
    const row = rows[next];
    if (!row?.cells.some((c) => c.colStart === cell.colStart && c.vMerge === "continue")) break;
    height += row.rowHeight;
  }
  return height;
}

/** Cuts off what overflows a row of exact height instead of painting over the next (#2846). */
export function clipExactRows(rows: PendingRow[], exact: (r: number) => boolean): void {
  rows.forEach((row, r) => {
    if (!exact(r)) return;
    for (const cell of row.cells) clipCell(cell, cellHeight(rows, r, cell) - (row.gap ?? 0));
  });
}

/** The inline drawing just placed stays inside an exactly tall row (#3486). */
export function clipInline(page: DocxLayoutPage, line: ClippedLine, kind: string): void {
  const { clip } = line;
  const placed = kind === "image" ? page.images.at(-1) : page.shapes.at(-1);
  if (clip && placed && placed.y + placed.height > clip.y + clip.height) placed.clip = clip;
}
