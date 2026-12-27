import { expect, test } from "vitest";
import { cellRole } from "../src/adapters/pptx/pptx-table-geometry.js";

test("PPTX merged edge cells override alternate column bands #2438", () => {
  const table = {
    x: 0,
    y: 0,
    width: 400,
    height: 160,
    rows: [[], [], [], []],
    firstCol: true,
    lastCol: true,
    lastRow: true,
    bandCol: true,
  };
  const role = (r: number, c: number, rows = 1, cols = 1) => cellRole(table, r, c, rows, cols, 4);
  expect(role(1, 2)).toEqual({ isHeader: false, isBanded: true });
  expect(role(1, 2, 1, 2)).toEqual({ isHeader: true, isBanded: false });
  expect(role(2, 1, 2).isHeader).toBe(true);
});
