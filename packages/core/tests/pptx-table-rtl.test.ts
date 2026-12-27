import { expect, test } from "vitest";
import {
  pushPptxTableSpans,
  resolvePptxTableGeometry,
} from "../src/adapters/pptx/pptx-table-render.js";

test("PPTX RTL merged cells start at the leftmost occupied coordinate #2439", () => {
  const table = {
    x: 40,
    y: 30,
    width: 300,
    height: 50,
    rtl: true,
    rows: [["First", "", "Last"]],
    colWidths: [50, 100, 150],
    cells: [[{ text: "First", colSpan: 2 }, { text: "", hMerge: true }, { text: "Last" }]],
  };
  expect(resolvePptxTableGeometry(table).colXs).toEqual([290, 190, 40]);
  const spans: [string, number, number][] = [];
  pushPptxTableSpans(table, (text, x, _y, w) => spans.push([text, x, w]));
  expect(spans).toEqual([
    ["First", 190, 150],
    ["Last", 40, 150],
  ]);
});
