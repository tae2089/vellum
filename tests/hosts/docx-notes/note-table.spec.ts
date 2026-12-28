import { expect, test } from "@playwright/test";
import { openFloats, spans } from "../docx-page/float-fixture";

test("#3418 DOCX table inside a footnote keeps its cells apart", async ({ page: p }) => {
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const table = `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell("left")}${cell("right")}</w:tr></w:tbl>`;
  await openFloats(
    p,
    '<w:p><w:r><w:t>body</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>',
    {
      "word/footnotes.xml": `<w:footnotes><w:footnote w:id="1">${table}<w:p/></w:footnote></w:footnotes>`,
    },
  );
  const x = async (text: string) => (await spans(p)).find((s) => s.text === text)?.x ?? 0;
  await expect.poll(() => x("right")).toBeGreaterThan(0);
  // The second column is 200pt to the right of the first.
  expect((await x("right")) - (await x("left"))).toBeGreaterThan(150);
});
