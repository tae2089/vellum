import { expect, test } from "@playwright/test";
import { openFloats, spans } from "../docx-page/float-fixture";
import { captureTable } from "../docx-table-fixture";

const p = (text: string, pPr = "") => `<w:p>${pPr}<w:r><w:t>${text}</w:t></w:r></w:p>`;

test("#3430 DOCX header table shading, merge and alignment", async ({ page }, info) => {
  const right = '<w:pPr><w:jc w:val="right"/></w:pPr>';
  const header = `<w:hdr><w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:val="clear" w:fill="FFCC00"/></w:tcPr>${p("merged", right)}</w:tc></w:tr></w:tbl></w:hdr>`;
  await openFloats(
    page,
    `${p("body")}<w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>`,
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  await captureTable(page, info, 3430);
  const found = await spans(page);
  const merged = found.find((s) => s.text === "merged");
  const body = found.find((s) => s.text === "body");
  // Right aligned across both 150 pt columns.
  expect((merged?.x ?? 0) + (merged?.width ?? 0) - (body?.x ?? 0)).toBeGreaterThan(270);
});
