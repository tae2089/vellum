import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX long cell continues inside the table on the next page #2736", async ({
  page: p,
}, info) => {
  const paragraphs = "<w:p><w:r><w:t>MMMM</w:t></w:r></w:p>".repeat(60);
  await openDocx(
    p,
    table(
      `<w:tr><w:tc><w:tcPr><w:shd w:fill="FFFF00"/></w:tcPr>${paragraphs}</w:tc></w:tr>`,
      "",
      [3000],
    ),
  );
  await button(p, "Page 2").click();
  const second = p.locator(".viewport canvas").nth(1);
  await expect(second).toBeVisible();
  await expect
    .poll(async () => (await countColors(second, { x: 56, y: 60, width: 100, height: 200 })).dark)
    .toBeGreaterThan(50);
  await captureTable(p, info, 2736);
  const above = await countColors(second, { x: 56, y: 30, width: 100, height: 23 });
  expect(above.dark).toBe(0);
  const first = await countColors(second, { x: 56, y: 55, width: 100, height: 14 });
  expect(first.dark).toBeGreaterThan(10);
});
