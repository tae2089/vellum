import { test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { expectHeader, field, openWithHeader } from "./header-fixture";

test("#2992 DOCX page field switches override the section format", async ({ page: p }, info) => {
  const body =
    '<w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/><w:pgNumType w:fmt="lowerRoman" w:start="3"/></w:sectPr>';
  const space = '<w:r><w:t xml:space="preserve"> | </w:t></w:r>';
  const header = ["PAGE", "PAGE \\* Arabic", "PAGE \\* ALPHABETIC", "PAGE \\* ArabicDash"]
    .map(field)
    .join(space);
  await openWithHeader(p, body, header);
  await expectHeader(p, 0, "HDR:iii | 3 | C | - 3 -");
  await captureTable(p, info, 2992);
});
