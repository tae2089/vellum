import { describe, expect, it } from "vitest";
import {
  layoutXlsxCellText,
  measureXlsxTextRows,
} from "../../src/adapters/xlsx/xlsx-text-layout.js";
import type { XlsxCell } from "../../src/adapters/xlsx/xlsx-types.js";

/** Wide capitals and narrow letters, unlike the estimate that calls both 0.6em. */
const measure = (text: string) =>
  Array.from(text).reduce((sum, ch) => sum + (ch === "W" ? 12 : ch === "i" ? 3 : 7), 0);

function lines(value: string, w: number) {
  const cell: XlsxCell = { row: 0, col: 0, ref: "A1", rawType: "s", value, wrapText: true };
  const box = { x: 0, y: 0, w, h: 400 };
  return layoutXlsxCellText(cell, box, box, measure, "serif").lines.map((line) =>
    line.pieces.map((piece) => piece.text).join(""),
  );
}

describe("#2897 wrapping by the drawn width", () => {
  it("breaks wide letters before the edge and keeps narrow ones together", () => {
    for (const line of lines("WWW WWW WWW WWWWWWWWWWWWWW", 60))
      expect(measure(line)).toBeLessThanOrEqual(48);
    expect(lines("iiii iiii iiii", 60)).toEqual(["iiii iiii", "iiii"]);
  });
  it("does not cut an emoji apart or start a line with closing punctuation", () => {
    const family = "👨‍👩‍👧‍👦";
    expect(lines(family.repeat(3), 62).join("|")).not.toMatch(/\u200d\||\|\u200d/);
    for (const line of lines("가나다라마바。사아자차카타。", 47)) expect(line).not.toMatch(/^。/);
  });
  it("still counts rows without a canvas", () => {
    const cell: XlsxCell = {
      row: 0,
      col: 0,
      ref: "A1",
      rawType: "s",
      value: "a b",
      wrapText: true,
    };
    expect(measureXlsxTextRows(cell, 100).count).toBe(1);
  });
});
