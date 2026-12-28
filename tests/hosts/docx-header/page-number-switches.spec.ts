import { expect, test } from "@playwright/test";
import { openFloats } from "../docx-page/float-fixture";
import { captureTable } from "../docx-table-fixture";

const field = (instr: string) =>
  `<w:p><w:fldSimple w:instr="${instr}"><w:r><w:t>i</w:t></w:r></w:fldSimple></w:p>`;

test("#3407 DOCX header page number switches", async ({ page: p }, info) => {
  const header = `<w:hdr>${field("PAGE \\* CardText")}${field("PAGE \\* DBNUM2")}${field("PAGE \\* Hex")}</w:hdr>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/><w:pgNumType w:fmt="lowerRoman" w:start="10"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  const text = p.locator('.page-slot[data-page="0"] .text-layer');
  for (const shown of ["ten", "拾", "A"]) await expect(text).toContainText(shown);
  await captureTable(p, info, 3407);
});
