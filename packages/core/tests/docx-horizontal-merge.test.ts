import { expect, test } from "vitest";
import { horizontalCells } from "../src/adapters/docx/docx-horizontal-merge.js";
import { DOCX_MAX_GRID_SPAN } from "../src/adapters/office-limits.js";

test("legacy horizontal merge chains preserve separate restarts and count grid spans #2417", () => {
  const cell = (props: string) => `<w:tc><w:tcPr>${props}</w:tcPr></w:tc>`;
  const restart = cell('<w:hMerge w:val="restart"/>');
  const continuation = cell("<w:hMerge/>");
  const chain =
    restart + continuation + cell('<w:hMerge w:val="continue"/><w:gridSpan w:val="2"/>');
  expect(
    horizontalCells(continuation + chain + restart + continuation + cell("")).map((c) => c.colSpan),
  ).toEqual([1, 4, 2, 1]);
  expect(() =>
    horizontalCells(restart + cell(`<w:hMerge/><w:gridSpan w:val="${DOCX_MAX_GRID_SPAN}"/>`)),
  ).toThrow(/gridSpan/);
});
