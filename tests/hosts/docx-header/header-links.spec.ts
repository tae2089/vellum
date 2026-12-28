import { expect, test } from "@playwright/test";
import { openFloats } from "../docx-page/float-fixture";
import { captureTable } from "../docx-table-fixture";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;

test("#3411 DOCX header bookmark and HYPERLINK field links can be pressed", async ({
  page: p,
}, info) => {
  const field = `${char("begin")}<w:r><w:instrText>HYPERLINK "https://example.com/field"</w:instrText></w:r>${char("separate")}${run("site")}${char("end")}`;
  const header = `<w:hdr><w:p><w:hyperlink w:anchor="later">${run("jump")}</w:hyperlink>${run(" or ")}${field}</w:p></w:hdr>`;
  const body = `<w:p>${run("first")}</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="later"/>${run("target")}<w:bookmarkEnd w:id="1"/></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>`;
  await openFloats(p, body, {
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
    "word/header1.xml": header,
  });
  const first = p.locator('.page-slot[data-page="0"]');
  await expect(first.locator('a[href="https://example.com/field"]')).toHaveCount(1);
  await captureTable(p, info, 3411);
  await first.locator(".link-layer a, .link-layer button").first().click();
  await expect(p.locator(".page-input")).toHaveValue("2");
});
