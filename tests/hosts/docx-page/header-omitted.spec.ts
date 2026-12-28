import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats } from "./float-fixture";

test("#2511 DOCX reports header content it does not show", async ({ page: p }, info) => {
  const header =
    '<w:hdr><w:p><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t>title</w:t></w:r></w:p></w:hdr>';
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  await p.getByRole("button", { name: "Show details" }).click();
  await expect(p.getByText(/header or footer/i).first()).toBeVisible();
  await captureTable(p, info, 2511);
});
