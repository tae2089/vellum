import { expect, test } from "@playwright/test";
import { button } from "../edit-fixture";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

test("DOCX an inside floating table changes sides on a mirrored even page #3448", async ({
  page: p,
}) => {
  const table =
    '<w:tbl><w:tblPr><w:tblpPr w:tblpXSpec="inside" w:vertAnchor="text"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:fill="FF0000"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>';
  const sect =
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="2000" w:right="1000" w:top="1440" w:bottom="1440"/></w:sectPr>';
  const settings = `<w:settings ${NS}><w:mirrorMargins/></w:settings>`;
  await openDocx(
    p,
    `${table}<w:p/><w:p><w:r><w:br w:type="page"/></w:r></w:p>${table}<w:p/>${sect}`,
    "",
    [{ name: "word/settings.xml", data: new TextEncoder().encode(settings) }],
  );
  const red = async (page: number, x: number) => {
    const canvas = p.locator(".viewport canvas").nth(page);
    return (await countColors(canvas, { x, y: 60, width: 40, height: 40 })).red;
  };
  await expect.poll(() => red(0, 105)).toBeGreaterThan(100);
  await button(p, "Page 2").click();
  // Inside is the right-hand side of an even page: it ends at the 100pt inner margin.
  await expect.poll(() => red(1, 440)).toBeGreaterThan(100);
  expect(await red(1, 55)).toBe(0);
});
