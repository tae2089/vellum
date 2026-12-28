import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats, spans } from "./float-fixture";

test("#2511 DOCX header table cells wrap their text", async ({ page: p }, info) => {
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const header = `<w:hdr><w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid><w:tr>${cell("a long header cell text that is wider than its column")}${cell("next")}</w:tr></w:tbl></w:hdr>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="rh"/></w:sectPr>',
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": header,
    },
  );
  const found = await spans(p);
  const next = found.find((s) => s.text === "next");
  const wrapped = found.filter((s) => s.text !== "next" && s.text !== "body");
  expect(wrapped.length).toBeGreaterThan(2);
  for (const span of wrapped) expect(span.x + span.width).toBeLessThanOrEqual((next?.x ?? 0) + 1);
  expect(found.find((s) => s.text === "body")?.y).toBeGreaterThan(wrapped.at(-1)?.y ?? 0);
  await captureTable(p, info, 2511);
});
