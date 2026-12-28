import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { button } from "../edit-fixture";
import { openFloats } from "./float-fixture";

test("#2511 DOCX header cells are separate words", async ({ page: p }, info) => {
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const header = `<w:hdr><w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell("left")}${cell("right")}</w:tr></w:tbl></w:hdr>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  const page = p.locator('.page-slot[data-page="0"]');
  await button(p, "Search").click();
  await button(p, "Whole Word").click();
  for (const word of ["left", "right"]) {
    await p.locator(".search-input").fill(word);
    await p.keyboard.press("Enter");
    await expect(page.locator(".search-hit")).toHaveCount(1);
    const [hit, span] = await Promise.all([
      page.locator(".search-hit").boundingBox(),
      page.locator(".text-layer span", { hasText: word }).boundingBox(),
    ]);
    expect(Math.abs((hit?.x ?? 0) - (span?.x ?? 0))).toBeLessThan(3);
  }
  await captureTable(p, info, 2511);
});
