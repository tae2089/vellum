import { estimateTextWidth } from "../docx-metrics.js";
import type { DocxRunStyle } from "../docx-types.js";

interface Wrappable {
  text: string;
  style: DocxRunStyle;
}

/** Words with their spaces; a word wider than the cell is cut into characters. */
function units(piece: Wrappable, width: number): string[] {
  return (piece.text.match(/\S+\s*|\s+/g) ?? []).flatMap((word) =>
    estimateTextWidth(word.trimEnd(), piece.style) > width ? Array.from(word) : [word],
  );
}

/** The lines a table cell's pieces take at its width (#2511). */
export function wrapCell<T extends Wrappable>(pieces: T[], width: number): T[][] {
  const lines: T[][] = [[]];
  let used = 0;
  for (const piece of pieces) {
    let text = "";
    const flush = () => {
      if (text) lines.at(-1)?.push({ ...piece, text });
      text = "";
    };
    // A picture or other textless piece stays whole.
    if (!piece.text) lines.at(-1)?.push(piece);
    for (const unit of units(piece, width)) {
      const size = estimateTextWidth(unit.trimEnd(), piece.style);
      if (used && used + size > width) {
        flush();
        lines.push([]);
        used = 0;
      }
      text += unit;
      used += estimateTextWidth(unit, piece.style);
    }
    flush();
  }
  return lines;
}
