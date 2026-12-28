import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX merged cell keeps its fill on the next page #2725", async ({ page: p }, info) => {
  const row = (merge: string) =>
    `<w:tr>${cell("", `${merge}<w:shd w:fill="FF0000"/>`)}${cell("row")}</w:tr>`;
  await openDocx(
    p,
    table(row('<w:vMerge w:val="restart"/>') + row("<w:vMerge/>").repeat(59), "", [2000, 2000]),
  );
  await button(p, "Page 2").click();
  const second = p.locator(".viewport canvas").nth(1);
  const red = async () => (await countColors(second, { x: 60, y: 60, width: 80, height: 100 })).red;
  await expect(second).toBeVisible();
  await expect.poll(red).toBeGreaterThan(5000);
  await captureTable(p, info, 2725);
});
