import { expect, test } from "@playwright/test";
import { openFloats, spans } from "../docx-page/float-fixture";
import { captureTable } from "../docx-table-fixture";

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

test("#3427 DOCX header lines follow the document grid", async ({ page }, info) => {
  await openFloats(
    page,
    `${p("body")}<w:sectPr><w:headerReference w:type="default" r:id="rh"/><w:docGrid w:type="lines" w:linePitch="800"/></w:sectPr>`,
    {
      "word/_rels/document.xml.rels":
        '<Relationships><Relationship Id="rh" Type="header" Target="header1.xml"/></Relationships>',
      "word/header1.xml": `<w:hdr>${p("upper")}${p("lower")}</w:hdr>`,
    },
  );
  await captureTable(page, info, 3427);
  const found = await spans(page);
  const y = (text: string) => found.find((s) => s.text === text)?.y ?? 0;
  expect(y("lower") - y("upper")).toBeGreaterThan(30);
});
