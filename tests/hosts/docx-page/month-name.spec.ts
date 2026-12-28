import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

test("#3419 DOCX w:monthLong reads in the document language", async ({ page: p }) => {
  await p.clock.setFixedTime(new Date(2026, 11, 3));
  await openFloats(
    p,
    '<w:p><w:r><w:t xml:space="preserve">작성 월: </w:t></w:r><w:r><w:monthLong/></w:r></w:p>',
  );
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toContainText("12월");
});
