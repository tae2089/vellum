import { describe, expect, it } from "vitest";
import { layoutXlsxSheetCell } from "../../src/adapters/xlsx/xlsx-cell-text.js";
import { computeXlsxOverflowWidth } from "../../src/adapters/xlsx/xlsx-overlays.js";
import type { XlsxCell, XlsxSheet } from "../../src/adapters/xlsx/xlsx-types.js";

describe("#2939 shrink to fit", () => {
  const cell: XlsxCell = {
    row: 0,
    col: 0,
    ref: "A1",
    value: "가".repeat(25),
    rawType: "s",
    shrinkToFit: true,
  };
  const env = {
    sheet: { name: "S", cells: new Map([["0:0", cell]]) } as unknown as XlsxSheet,
    layout: {
      rowStart: 0,
      colWidths: [89, 89],
      colXs: [40, 129],
      rowYs: [0],
      width: 800,
      mergeByOrigin: new Map(),
      hiddenCells: new Set<string>(),
    },
    defaultColW: 89,
    overflowFn: computeXlsxOverflowWidth,
    measure: (text: string, font: { size: number }) => text.length * font.size,
    fontStack: "serif",
  };

  it("shrinks below 7px until the text is inside its own cell", () => {
    const layout = layoutXlsxSheetCell(env, cell, { x: 40, y: 0, w: 89, h: 20 }, undefined);
    const pieces = layout.lines.flatMap((line) => line.pieces);
    const left = Math.min(...pieces.map((p) => p.x));
    const right = Math.max(...pieces.map((p) => p.x + p.w));
    expect(left).toBeGreaterThanOrEqual(40);
    expect(right).toBeLessThanOrEqual(129);
    expect(layout.clip.x + layout.clip.w).toBeLessThanOrEqual(129);
  });
});
