import { expect, test } from "@playwright/test";
import { inkLines, openDocx } from "./docx-open";

test("DOCX a bottom-aligned cell of a split row stands at the bottom #3439", async ({
  page: p,
}) => {
  const paragraph = "<w:p><w:r><w:t>a</w:t></w:r></w:p>";
  const cell = (body: string, props = "") => `<w:tc><w:tcPr>${props}</w:tcPr>${body}</w:tc>`;
  const row = `<w:tr>${cell(paragraph.repeat(60))}${cell("<w:p><w:r><w:t>MMMMMMMM</w:t></w:r></w:p>", '<w:vAlign w:val="bottom"/>')}</w:tr>`;
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>${row}</w:tbl>`,
  );
  await expect.poll(async () => (await inkLines(canvas)).length).toBeGreaterThan(10);
  // The long letters of the second column are the widest ink: they sit far down the page.
  const wide = (await inkLines(canvas)).filter((line) => line.right > 260);
  expect(wide).toHaveLength(1);
  expect(wide[0]?.top).toBeGreaterThan(700);
});
