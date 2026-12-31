import { describe, expect, it } from "vitest";
import { computeAutoFitColumnWidths } from "../src/adapters/xlsx/xlsx-autofit.js";
import { computeXlsxColumnLayout } from "../src/adapters/xlsx/xlsx-layout.js";
import type { XlsxCell, XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

function makeSheet(cells: XlsxCell[], merges: XlsxSheet["merges"] = []): XlsxSheet {
  const map = new Map<string, XlsxCell>();
  for (const c of cells) map.set(c.ref, c);
  return {
    name: "Sheet1",
    rows: 10,
    cols: 3,
    cells: map,
    merges,
    colWidths: new Map(),
  };
}

describe("XLSX column auto-fit", () => {
  it("widens CJK columns more than equal-length ASCII columns", () => {
    const sheet = makeSheet([
      { row: 0, col: 0, ref: "A1", value: "abcdefghij", rawType: "s" },
      { row: 0, col: 1, ref: "B1", value: "가나다라마바사아자차", rawType: "s" },
    ]);
    const fitted = computeAutoFitColumnWidths(sheet, 64);
    expect(fitted.get(0)).toBeGreaterThan(64);
    expect(fitted.get(1) ?? 0).toBeGreaterThan(fitted.get(0) ?? 0);
  });

  it("ignores wrapped cells and horizontally merged cells", () => {
    const sheet = makeSheet(
      [
        {
          row: 0,
          col: 0,
          ref: "A1",
          value: "Very long wrapped text that should not widen column",
          rawType: "s",
          wrapText: true,
        },
        {
          row: 0,
          col: 1,
          ref: "B1",
          value: "Very long merged banner heading spanning two columns",
          rawType: "s",
        },
      ],
      [{ startRow: 0, startCol: 1, endRow: 0, endCol: 2 }],
    );
    const fitted = computeAutoFitColumnWidths(sheet, 64);
    expect(fitted.size).toBe(0);
  });

  it("applies auto-fit minimum widths when computeXlsxColumnLayout sets autoFitColumns=true", () => {
    const sheet = makeSheet([
      { row: 0, col: 0, ref: "A1", value: "상세 품목 설명 테스트 문자열", rawType: "s" },
    ]);
    const normal = computeXlsxColumnLayout(sheet, 64, undefined, false);
    const autoFit = computeXlsxColumnLayout(sheet, 64, undefined, true);
    expect(autoFit.colWidths[0] ?? 0).toBeGreaterThan(normal.colWidths[0] ?? 0);
  });
});
