import { expect, test } from "@playwright/test";
import { inkLines, openDocx } from "./docx-open";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

test("DOCX table cell lines take grid rows with adjustLineHeightInTable #3427", async ({
  page: p,
}) => {
  const paragraph = "<w:p><w:r><w:t>MMMM</w:t></w:r></w:p>";
  const settings = `<w:settings ${NS}><w:compat><w:adjustLineHeightInTable/></w:compat></w:settings>`;
  const canvas = await openDocx(
    p,
    `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${paragraph}${paragraph}</w:tc></w:tr></w:tbl><w:sectPr><w:docGrid w:type="lines" w:linePitch="800"/></w:sectPr>`,
    "",
    [{ name: "word/settings.xml", data: new TextEncoder().encode(settings) }],
  );
  await expect.poll(async () => (await inkLines(canvas)).length).toBeGreaterThanOrEqual(2);
  const tops = (await inkLines(canvas))
    .filter((line) => line.bottom - line.top > 4)
    .map((line) => line.top);
  // A 40pt grid puts the two lines about 40pt apart instead of about 16pt.
  expect((tops[1] ?? 0) - (tops[0] ?? 0)).toBeGreaterThan(32);
});
