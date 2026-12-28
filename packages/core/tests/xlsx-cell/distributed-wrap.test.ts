import { describe, expect, it } from "vitest";
import {
  layoutXlsxCellText,
  measureXlsxTextRows,
} from "../../src/adapters/xlsx/xlsx-text-layout.js";
import type { XlsxCell } from "../../src/adapters/xlsx/xlsx-types.js";

const cell: XlsxCell = {
  row: 0,
  col: 0,
  ref: "A1",
  rawType: "s",
  value: "균등 분할은 줄을 바꿔야 하는 긴 문장입니다",
  align: "left",
  specialAlign: "distributed",
};

describe("#2940 horizontally distributed long text", () => {
  it("wraps at the cell width and spreads each line inside it", () => {
    const box = { x: 0, y: 0, w: 90, h: 100 };
    const { lines } = layoutXlsxCellText(cell, box, box, (t, s) => t.length * s.size, "serif");
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines)
      for (const piece of line.pieces) expect(piece.x + piece.w).toBeLessThanOrEqual(90);
    expect(measureXlsxTextRows(cell, 90).count).toBe(lines.length);
  });
  it("leaves numbers on one line", () => {
    expect(measureXlsxTextRows({ ...cell, rawType: "n", value: "1234567890123" }, 30).count).toBe(
      1,
    );
  });
});
