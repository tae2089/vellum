import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { emu, openFloats } from "./float-fixture";

test("#2555 DOCX shapes use the document theme", async ({ page: p }, info) => {
  const theme =
    '<a:theme><a:themeElements><a:clrScheme name="c"><a:accent1><a:srgbClr val="00AA00"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
  const shape = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(100)}"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr><wps:style><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef></wps:style></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  await openFloats(p, `<w:p><w:r><w:t>body</w:t></w:r></w:p>${shape}`, {
    "word/theme/theme1.xml": theme,
  });
  const canvas = p.locator('.page-slot[data-page="0"] canvas').first();
  const color = () =>
    canvas.evaluate((c: HTMLCanvasElement) =>
      Array.from(
        c.getContext("2d")?.getImageData((c.width * 154) / 595, (c.height * 120) / 842, 1, 1)
          .data ?? [],
      ).slice(0, 3),
    );
  await expect.poll(color).toEqual([0, 170, 0]);
  await captureTable(p, info, 2555);
});
