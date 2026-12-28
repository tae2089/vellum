import { expect, test } from "@playwright/test";
import { openFloats } from "../docx-page/float-fixture";

test("#3713 DOCX footnote joins paragraphs whose mark its style hides", async ({ page: p }) => {
  const run = (text: string) =>
    `<w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const note = `<w:footnotes><w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="H"/></w:pPr>${run("joined ")}</w:p><w:p>${run("together")}</w:p></w:footnote></w:footnotes>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>',
    {
      "word/styles.xml":
        '<w:styles><w:style w:type="paragraph" w:styleId="H"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>',
      "word/footnotes.xml": note,
    },
  );
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toContainText("joined together");
});
