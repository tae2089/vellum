import { expect, type Page, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

/** Filled 11.5pt bands of the nested column that show no text. */
async function emptyBoxes(canvas: ReturnType<Page["locator"]>) {
  let empty = 0;
  for (let y = 56; y + 9 < 780; y += 11.5) {
    const found = await countColors(canvas, { x: 62, y, width: 60, height: 9 });
    if (found.green > 300 && found.dark === 0) empty++;
  }
  return empty;
}

test("DOCX nested table rows move to the next page whole #2926", async ({ page: p }, info) => {
  const rows = Array.from(
    { length: 90 },
    (_, i) => `<w:tr>${cell(`inner ${i + 1}`, '<w:shd w:fill="00FF00"/>')}</w:tr>`,
  ).join("");
  const first = await openDocx(
    p,
    table(`<w:tr><w:tc>${table(rows, "", [2000])}<w:p/></w:tc></w:tr>`, "", [3000]),
  );
  expect(await emptyBoxes(first)).toBe(0);
  await button(p, "Page 2").click();
  const second = p.locator(".viewport canvas").nth(1);
  await expect(second).toBeVisible();
  await expect
    .poll(async () => (await countColors(second, { x: 60, y: 54, width: 80, height: 100 })).green)
    .toBeGreaterThan(1000);
  await second.evaluate((c) => c.scrollIntoView({ block: "start" }));
  await captureTable(p, info, 2926);
  const top = await countColors(second, { x: 62, y: 55, width: 60, height: 11 });
  expect(top.green).toBeGreaterThan(300);
  expect(top.dark).toBeGreaterThan(20);
  expect(await emptyBoxes(second)).toBe(0);
});
