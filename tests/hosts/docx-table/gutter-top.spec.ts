import { expect, test } from "@playwright/test";
import { inkLines, openDocx } from "./docx-open";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

test("DOCX gutterAtTop moves the body down, not inward #3451", async ({ page: p }) => {
  const sect =
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:gutter="720"/></w:sectPr>';
  const canvas = await openDocx(p, `<w:p><w:r><w:t>MMMM</w:t></w:r></w:p>${sect}`, "", [
    {
      name: "word/settings.xml",
      data: new TextEncoder().encode(`<w:settings ${NS}><w:gutterAtTop/></w:settings>`),
    },
  ]);
  await expect.poll(async () => (await inkLines(canvas)).length).toBeGreaterThan(0);
  const [line] = await inkLines(canvas);
  // 72pt left and 108pt top instead of 108pt left and 72pt top.
  expect(line?.left).toBeLessThan(90);
  expect(line?.top).toBeGreaterThan(105);
});
