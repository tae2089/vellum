import { expect, test } from "@playwright/test";
import { openFloats } from "./float-fixture";

test("#3364 DOCX footnote joins paragraphs whose mark was deleted", async ({ page: p }) => {
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const note = `<w:footnotes><w:footnote w:id="1"><w:p><w:pPr><w:rPr><w:del w:id="1" w:author="a"/></w:rPr></w:pPr>${run("joined ")}</w:p><w:p>${run("together")}</w:p></w:footnote></w:footnotes>`;
  await openFloats(p, `<w:p>${run("body")}<w:r><w:footnoteReference w:id="1"/></w:r></w:p>`, {
    "word/footnotes.xml": note,
  });
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toContainText("joined together");
});
