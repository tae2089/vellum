import { graphemes } from "../../graphemes.js";
import type { XlsxCellDrawGrid } from "./xlsx-cell-draw.js";
import type { XlsxCell, XlsxSheet } from "./xlsx-types.js";

export function expandCenter(
  rect: { x: number; w: number },
  sheet: XlsxSheet,
  layout: XlsxCellDrawGrid,
  row: number,
  col: number,
) {
  for (let i = col + 1; i < layout.colWidths.length; i++) {
    const key = `${row}:${i}`;
    const next = sheet.cells.get(key);
    if (
      next?.specialAlign !== "centerContinuous" ||
      next.value ||
      layout.mergeByOrigin.has(key) ||
      layout.hiddenCells.has(key)
    )
      break;
    const w = layout.colWidths[i];
    if (sheet.rightToLeft) rect.x -= w;
    rect.w += w;
  }
}

type Run = { text: string; font: string; width?: number };

export function paintAligned(
  ctx: CanvasRenderingContext2D,
  mode: XlsxCell["specialAlign"],
  runs: Run[],
  x: number,
  available: number,
  draw: (text: string, x: number, index: number) => void,
) {
  if (mode !== "distributed" && mode !== "fill") {
    runs.forEach((run, i) => {
      draw(run.text, x, i);
      x += run.width ?? 0;
    });
    return undefined;
  }
  const pieces = runs.flatMap((run, i) => {
    ctx.font = run.font;
    const texts = mode === "distributed" ? Array.from(graphemes(run.text)) : [run.text];
    return texts.map((text) => ({ text, i, w: ctx.measureText(text).width }));
  });
  const width = pieces.reduce((sum, p) => sum + p.w, 0);
  const extra = Math.max(0, available - width);
  const gap = mode === "distributed" && pieces.length > 1 ? extra / (pieces.length - 1) : 0;
  if (mode === "distributed" && pieces.length === 1) x += extra / 2;
  const repeats =
    mode === "fill" && width > 0 ? Math.min(1024, Math.max(1, Math.floor(available / width))) : 1;
  for (let n = 0; n < repeats; n++) {
    for (const p of pieces) {
      draw(p.text, x, p.i);
      x += p.w + gap;
    }
  }
  return width * repeats + Math.max(0, pieces.length - 1) * gap;
}

export function resolveCellTextX(
  rect: { x: number; w: number },
  align: "left" | "center" | "right",
  indentPx: number,
): number {
  if (align === "center") return rect.x + rect.w / 2;
  if (align === "right") return rect.x + rect.w - 8 - indentPx;
  return rect.x + 8 + indentPx;
}
