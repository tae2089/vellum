import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

test("DOCX deleted paragraphs, rows and cells leave no space #2828", async ({ page: p }, info) => {
  const del = 'w:id="1" w:author="a"';
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const deleted = `<w:p><w:pPr><w:rPr><w:del ${del}/></w:rPr></w:pPr><w:del ${del}><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>`;
  const canvas = await openDocx(
    p,
    paragraph("first") +
      deleted.repeat(3) +
      paragraph("second") +
      table(
        `<w:tr>${cell("kept")}${cell("removed", `<w:cellDel ${del}/>`)}</w:tr><w:tr><w:trPr><w:del ${del}/></w:trPr>${cell("row")}</w:tr>`,
      ),
  );
  await captureTable(p, info, 2828);
  const lines = (await inkLines(canvas)).filter((line) => line.bottom - line.top > 3);
  expect(lines).toHaveLength(3);
  // Three empty paragraphs would add more than 60pt between the first two lines.
  expect(lines[1].top - lines[0].top).toBeLessThan(30);
  // The row holds the kept cell only: nothing is drawn right of its 150pt.
  expect(lines[2].right).toBeLessThan(204);
});
