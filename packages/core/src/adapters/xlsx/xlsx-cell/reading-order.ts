import { piecesWidth, type XlsxTextPiece } from "../xlsx-text-pieces.js";
import type { XlsxCell } from "../xlsx-types.js";

/** `readingOrder="2"`: the cell is a right-to-left paragraph (#2941). */
export type XlsxReadingCell = XlsxCell & { readingRtl?: true };

export const readsRightToLeft = (cell: XlsxReadingCell) => cell.readingRtl === true;

/** Turns a line's pieces around, so the first run of rich text is the rightmost. */
export function mirrorPieces(cell: XlsxReadingCell, pieces: XlsxTextPiece[]): void {
  if (!cell.readingRtl || pieces.length < 2) return;
  const left = pieces[0]?.x ?? 0;
  const right = left + piecesWidth(pieces.map((p) => ({ ...p, x: p.x - left })));
  for (const piece of pieces) piece.x = left + right - piece.x - piece.w;
}
