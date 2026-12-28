import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

test("DOCX noWrap and tcFitText cells keep their text on one line #2479", async ({
  page: p,
}, info) => {
  const long = "alpha beta gamma delta";
  const row = (tcPr: string) => `<w:tr>${cell(long, tcPr)}</w:tr>`;
  const canvas = await openDocx(
    p,
    `${table(row("<w:tcFitText/>"), "", [1500])}<w:p/>${table(row("<w:noWrap/>"), "", [1500])}`,
  );
  await captureTable(p, info, 2479);
  const lines = (await inkLines(canvas)).filter((line) => line.bottom - line.top > 3);
  expect(lines).toHaveLength(2);
  // The fitted text stays inside the 75pt cell; the unwrapped text runs past it.
  expect(lines[0].right).toBeLessThan(130);
  expect(lines[1].right).toBeGreaterThan(150);
});
