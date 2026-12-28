import { expect, test } from "@playwright/test";
import { captureTable, openTable, table } from "../docx-table-fixture";
import { button } from "../edit-fixture";

test("#2583 DOCX search highlights vertical cell text where it is drawn", async ({
  page: p,
}, info) => {
  const cell = `<w:tc><w:tcPr><w:textDirection w:val="tbRl"/></w:tcPr><w:p><w:r><w:t>vertical</w:t></w:r></w:p></w:tc>`;
  await openTable(
    p,
    table(`<w:tr><w:trPr><w:trHeight w:val="2000"/></w:trPr>${cell}</w:tr>`, "", [3000]),
  );
  await button(p, "Search").click();
  await p.locator(".search-input").fill("tical");
  await p.keyboard.press("Enter");
  const hits = p.locator('.page-slot[data-page="0"] .search-hit');
  await expect(hits.first()).toBeVisible();
  const boxes = await Promise.all((await hits.all()).map((hit) => hit.boundingBox()));
  const xs = boxes.map((box) => box?.x ?? 0);
  const ys = boxes.map((box) => box?.y ?? 0);
  // The matched characters run down the cell, not across it.
  expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(Math.max(...xs) - Math.min(...xs) + 10);
  await captureTable(p, info, 2583);
});
