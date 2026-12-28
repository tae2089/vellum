import { expect, test } from "@playwright/test";
import { openFloats, spans } from "../docx-page/float-fixture";
import { captureTable } from "../docx-table-fixture";

test("#3710 DOCX header takes the document defaults", async ({ page }, info) => {
  const styles =
    '<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>';
  await openFloats(
    page,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": "<w:hdr><w:p><w:r><w:t>title</w:t></w:r></w:p></w:hdr>",
      "word/styles.xml": styles,
    },
  );
  await captureTable(page, info, 3710);
  const title = (await spans(page)).find((s) => s.text === "title");
  expect(title?.height ?? 0).toBeGreaterThan(18);
});
