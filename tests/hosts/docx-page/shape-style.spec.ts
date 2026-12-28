import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2555 DOCX shapes use their wps:style colors", async ({ page: p }, info) => {
  const style =
    '<wps:style><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></wps:style>';
  const canvas = await openTable(
    p,
    `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="2540000" cy="1270000"/><a:graphic><a:graphicData><wps:wsp><wps:spPr><a:prstGeom prst="rect"/></wps:spPr>${style}<wps:txbx><w:txbxContent><w:p><w:r><w:t>white</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
  );
  const color = await canvas.evaluate((c: HTMLCanvasElement) =>
    Array.from(
      c.getContext("2d")?.getImageData((c.width * 154) / 595, (c.height * 120) / 842, 1, 1).data ??
        [],
    ),
  );
  expect(color.slice(0, 3)).toEqual([68, 114, 196]);
  await captureTable(p, info, 2555);
});
