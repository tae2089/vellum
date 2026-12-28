import { expect, test } from "@playwright/test";
import { openFloats, spans } from "../docx-page/float-fixture";
import { captureTable } from "../docx-table-fixture";

const p = (body: string) => `<w:p>${body}</w:p>`;
const r = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;

test("#3709 DOCX tab in a header table cell stays in the cell", async ({ page }, info) => {
  const header = `<w:hdr><w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${p(`<w:r><w:tab/><w:t>100.25</w:t></w:r>`)}</w:tc><w:tc>${p(r("next"))}</w:tc></w:tr></w:tbl></w:hdr>`;
  await openFloats(
    page,
    `${p(r("body"))}<w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>`,
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  await captureTable(page, info, 3709);
  const found = await spans(page);
  const next = found.find((s) => s.text.trim() === "next");
  const value = found.find((s) => s.text.includes("100.25"));
  expect(next).toBeDefined();
  expect(Math.abs((next?.y ?? 0) - (value?.y ?? 99))).toBeLessThan(3);
});
