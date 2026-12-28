import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats, spans } from "./float-fixture";

test("#2511 DOCX header cell paragraphs are separate lines", async ({ page: p }, info) => {
  const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const header = `<w:hdr><w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${para("upper")}${para("lower")}</w:tc></w:tr></w:tbl></w:hdr>`;
  await openFloats(
    p,
    `${para("body")}<w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>`,
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  const found = await spans(p);
  const y = (text: string) => found.find((s) => s.text === text)?.y ?? 0;
  expect(y("lower")).toBeGreaterThan(y("upper") + 8);
  await captureTable(p, info, 2511);
});
