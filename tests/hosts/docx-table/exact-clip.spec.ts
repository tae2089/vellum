import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

test("DOCX exact rows do not spill into the next row #2846", async ({ page: p }, info) => {
  const lines = (texts: string[]) =>
    `<w:tc>${texts.map((t) => `<w:p><w:pPr><w:spacing w:after="0"/></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`).join("")}</w:tc>`;
  const canvas = await openDocx(
    p,
    table(
      `<w:tr><w:trPr><w:trHeight w:val="320" w:hRule="exact"/></w:trPr>${lines(["first", "hidden"])}</w:tr>` +
        `<w:tr><w:trPr><w:trHeight w:val="320" w:hRule="exact"/></w:trPr>${lines(["second"])}</w:tr>`,
      "",
      [3000],
    ),
  );
  await captureTable(p, info, 2846);
  // Two 16pt rows: one line of text in each and nothing below the table.
  const text = await inkLines(canvas);
  expect(text.filter((line) => line.count > 20 && line.bottom - line.top > 3)).toHaveLength(2);
  expect(Math.max(...text.map((line) => line.bottom))).toBeLessThan(88);
});
