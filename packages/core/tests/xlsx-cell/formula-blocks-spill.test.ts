import { describe, expect, it } from "vitest";
import { layoutXlsxSheetCell } from "../../src/adapters/xlsx/xlsx-cell-text.js";
import { computeXlsxOverflowWidth } from "../../src/adapters/xlsx/xlsx-overlays.js";
import type { XlsxCell, XlsxSheet } from "../../src/adapters/xlsx/xlsx-types.js";

const text = (col: number, extra: Partial<XlsxCell> = {}): XlsxCell => ({
  row: 0,
  col,
  ref: `${"ABC"[col]}1`,
  rawType: "s",
  value: "long text ".repeat(4),
  ...extra,
});

/** The horizontal room of the cell in `col` when `neighbour` sits next to it. */
function extent(col: number, neighbour: XlsxCell, align?: XlsxCell["align"]) {
  const cell = text(col, align ? { align } : {});
  const cells = new Map([
    [`0:${col}`, cell],
    [`0:${neighbour.col}`, neighbour],
  ]);
  const env = {
    sheet: { name: "S", cells } as unknown as XlsxSheet,
    layout: {
      rowStart: 0,
      colWidths: [50, 50, 50],
      rowYs: [0],
      mergeByOrigin: new Map(),
      hiddenCells: new Set<string>(),
    },
    defaultColW: 50,
    overflowFn: computeXlsxOverflowWidth,
    measure: (value: string) => value.length * 6,
    fontStack: "serif",
  };
  const rect = { x: col * 50, y: 0, w: 50, h: 20 };
  return layoutXlsxSheetCell(env, cell, rect, undefined).clip;
}

describe("#2937 a formula that returns an empty string", () => {
  const blank: Partial<XlsxCell> = { value: "", rawType: "str", formula: '""' };
  it("stops the text of the cell before it, and after it", () => {
    expect(extent(0, text(1, blank)).w).toBe(48);
    expect(extent(2, text(1, blank), "right").w).toBe(48);
    expect(extent(0, text(1, { ...blank, formula: "" })).w).toBe(48);
  });
  it("leaves truly empty styled cells open", () => {
    expect(extent(0, text(1, { value: "" })).w).toBe(148);
  });
});
