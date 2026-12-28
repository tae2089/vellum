import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";
import { button } from "../edit-fixture";

test("#2506 DOCX keepNext chain stays together", async ({ page: p }, info) => {
  const kept = (text: string) =>
    `<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = Array.from({ length: 61 }, (_, i) => paragraph(`line${i}`)).join("");
  await openTable(p, `${body}${kept("head1")}${kept("head2")}${kept("head3")}${paragraph("tail")}`);
  await button(p, "Page 2").click();
  const second = p.locator('.page-slot[data-page="1"] .text-layer');
  await expect(second).toContainText("head1");
  await expect(second).toContainText("tail");
  await captureTable(p, info, 2506);
});
