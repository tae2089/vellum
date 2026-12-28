import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX nested cell taller than a page continues on the next #2926", async ({
  page: p,
}, info) => {
  const lines = Array.from(
    { length: 90 },
    (_, i) => `<w:p><w:r><w:t>inner ${i + 1}</w:t></w:r></w:p>`,
  ).join("");
  const inner = table(
    `<w:tr><w:tc><w:tcPr><w:shd w:fill="00FF00"/></w:tcPr>${lines}</w:tc></w:tr>`,
    "",
    [2000],
  );
  await openDocx(
    p,
    table(`<w:tr><w:tc>${inner}${cell("").slice(14, -7)}</w:tc></w:tr>`, "", [3000]),
  );
  // Ninety 11.5pt lines take two pages, not one page each.
  await expect(button(p, "Page 2")).toBeVisible();
  await expect(button(p, "Page 3")).toHaveCount(0);
  await button(p, "Page 2").click();
  const second = p.locator(".viewport canvas").nth(1);
  await expect(second).toBeVisible();
  const at = (y: number) => countColors(second, { x: 62, y, width: 60, height: 12 });
  await expect.poll(async () => (await at(56)).green).toBeGreaterThan(300);
  await second.evaluate((c) => c.scrollIntoView({ block: "start" }));
  await captureTable(p, info, 2926);
  for (const y of [56, 120, 200]) expect((await at(y)).dark).toBeGreaterThan(10);
});
