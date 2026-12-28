import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { inkLines, openDocx } from "./docx-open";
import { countColors } from "./pixels";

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

test("DOCX exact row lower than its line shows the text cut off #2846", async ({
  page: p,
}, info) => {
  const canvas = await openDocx(
    p,
    table(
      `<w:tr><w:trPr><w:trHeight w:val="160" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r><w:t>HHHH</w:t></w:r></w:p></w:tc></w:tr>`,
      "",
      [3000],
    ),
  );
  await captureTable(p, info, 2846);
  // An 8pt row from 54pt: the letters show down to its edge and no further.
  const inside = await countColors(canvas, { x: 58, y: 54, width: 60, height: 8 });
  expect(inside.dark).toBeGreaterThan(10);
  const below = await countColors(canvas, { x: 58, y: 63, width: 60, height: 10 });
  expect(below.dark).toBe(0);
  await button(p, "Search").click();
  await p.locator(".search-input").fill("HHHH");
  await p.keyboard.press("Enter");
  await expect(p.locator(".search-hit").first()).toBeVisible();
});
