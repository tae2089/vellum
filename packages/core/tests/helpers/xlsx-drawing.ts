import { drawXlsxGridCells } from "../../src/adapters/xlsx/xlsx-cell-draw.js";
import { computeXlsxOverflowWidth } from "../../src/adapters/xlsx/xlsx-overlays.js";
import { computeXlsxGridLayout } from "../../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../../src/adapters/xlsx/xlsx-types.js";

export interface DrawnRect {
  op: "fillRect" | "strokeRect";
  style: unknown;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Draws a sheet's cells onto a recording context, one cell per 100x20 box from the origin. */
export function drawCells(sheet: XlsxSheet): {
  rects: DrawnRect[];
  fillsAt(row: number, col: number): unknown[];
  layout: ReturnType<typeof computeXlsxGridLayout>;
} {
  const rects: DrawnRect[] = [];
  const state: Record<string, unknown> = {
    fillStyle: "",
    strokeStyle: "",
    measureText: (text: string) => ({ width: text.length * 6 }),
    createPattern: (tile: unknown) => ({ tile }),
    fillRect: (x: number, y: number, w: number, h: number) =>
      rects.push({ op: "fillRect", style: state.fillStyle, x, y, w, h }),
    strokeRect: (x: number, y: number, w: number, h: number) =>
      rects.push({ op: "strokeRect", style: state.strokeStyle, x, y, w, h }),
  };
  const ctx = new Proxy(state, {
    get: (target, key: string) => (key in target ? target[key] : () => undefined),
  }) as unknown as CanvasRenderingContext2D;
  const layout = computeXlsxGridLayout(sheet);
  const box = (r: number, c: number) => ({ x: c * 100, y: r * 20, w: 100, h: 20 });
  drawXlsxGridCells(ctx, sheet, layout, "sans-serif", new Map(), box, 64, computeXlsxOverflowWidth);
  const fillsAt = (r: number, c: number) =>
    rects
      .filter((d) => d.op === "fillRect" && d.x === c * 100 && d.y === r * 20)
      .map((d) => d.style);
  return { rects, fillsAt, layout };
}
