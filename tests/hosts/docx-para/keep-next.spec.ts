import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, table } from "../docx-table-fixture";

const para = (text: string, props = "") =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="320" w:lineRule="exact"/>${props}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const filler = Array.from({ length: 12 }, (_, i) => para(`Filler line ${i + 1}`)).join("");
const section =
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/><w:pgMar w:left="720" w:right="720" w:top="720" w:bottom="720"/></w:sectPr>';

test("DOCX keepNext moves a heading with the first indivisible table row #2506", async ({
  page,
}, info) => {
  const row = `<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="800" w:hRule="exact"/></w:trPr>${cell("First table row")}</w:tr>`;
  await openTable(
    page,
    filler + para("Keep with table", "<w:keepNext/>") + table(row, "", [4000]) + section,
  );
  const first = page.locator('.page-slot[data-page="0"] .text-layer');
  const second = page.locator('.page-slot[data-page="1"] .text-layer');
  await expect(first).not.toContainText("Keep with table");
  await expect(second).toContainText("Keep with table");
  await expect(second).toContainText("First table row");
  await captureTable(page, info, 2506);
});

test("DOCX keepNext measures every line of a following keepLines paragraph #2506", async ({
  page,
}) => {
  const next = para(
    "First body line</w:t><w:br/><w:t>Second body line</w:t><w:br/><w:t>Third body line",
    "<w:keepLines/>",
  );
  await openTable(page, filler + para("Keep with body", "<w:keepNext/>") + next + section);
  await expect(page.locator('.page-slot[data-page="0"] .text-layer')).not.toContainText(
    "Keep with body",
  );
  const second = page.locator('.page-slot[data-page="1"] .text-layer');
  await expect(second).toContainText("Keep with body");
  await expect(second).toContainText("Third body line");
});
