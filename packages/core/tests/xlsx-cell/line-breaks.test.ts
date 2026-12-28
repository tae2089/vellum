import { describe, expect, it } from "vitest";
import {
  layoutXlsxCellText,
  measureXlsxTextRows,
} from "../../src/adapters/xlsx/xlsx-text-layout.js";
import type { XlsxCell } from "../../src/adapters/xlsx/xlsx-types.js";

const cell: XlsxCell = { row: 0, col: 0, ref: "A1", rawType: "s", value: "첫째\n둘째" };
const box = { x: 0, y: 0, w: 200, h: 40 };
const lines = (value: XlsxCell) =>
  layoutXlsxCellText(value, box, box, (text) => text.length * 6, "serif").lines;

describe("#2616 line breaks in a cell that does not wrap", () => {
  it("draws one line and asks for one row", () => {
    expect(lines(cell)).toHaveLength(1);
    expect(lines({ ...cell, textRotation: 45 })).toHaveLength(1);
    expect(measureXlsxTextRows(cell, 200).count).toBe(1);
  });
  it("still breaks when the cell wraps", () => {
    expect(lines({ ...cell, wrapText: true })).toHaveLength(2);
    expect(measureXlsxTextRows({ ...cell, wrapText: true }, 200).count).toBe(2);
  });
});
