import { expect, it } from "vitest";
import { visibleCell } from "../src/adapters/xlsx/xlsx-view-value.js";

it("keeps a formatted cached zero intact when switching formula and zero display", () => {
  const cell = {
    row: 0,
    col: 0,
    ref: "A1",
    value: "0.00",
    formula: "4-4",
    rawNumericValue: 0,
    rawType: "n" as const,
  };
  expect(visibleCell({ showZeros: false }, cell).value).toBe("");
  expect(visibleCell({ showZeros: false, showFormulas: true }, cell).value).toBe("=4-4");
  expect(visibleCell({}, cell).value).toBe("0.00");
  expect(visibleCell({ showFormulas: true }, { ...cell, formula: "=4-4" }).value).toBe("=4-4");
});
