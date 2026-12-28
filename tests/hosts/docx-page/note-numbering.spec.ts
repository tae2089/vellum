import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openFloats, spans } from "./float-fixture";

test("#2611 DOCX footnote start number and position", async ({ page: p }, info) => {
  const footnotes =
    '<w:footnotes><w:footnote w:id="1"><w:p><w:r><w:t>noted</w:t></w:r></w:p></w:footnote></w:footnotes>';
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:footnotePr><w:pos w:val="beneathText"/><w:numStart w:val="5"/></w:footnotePr></w:sectPr>',
    { "word/footnotes.xml": footnotes },
  );
  const note = (await spans(p)).find((s) => s.text.includes("noted"));
  expect(note?.text).toContain("[5]");
  expect(note?.y).toBeLessThan(120);
  await captureTable(p, info, 2611);
});
