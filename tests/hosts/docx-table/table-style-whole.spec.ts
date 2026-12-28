import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

const styles =
  '<w:style w:type="table" w:styleId="T"><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:color w:val="008000"/></w:rPr><w:tcPr><w:shd w:fill="CCE5FF"/><w:vAlign w:val="bottom"/></w:tcPr></w:style>';

test("DOCX table style formats text, alignment and fill of every cell #2771", async ({
  page: p,
}, info) => {
  const canvas = await openDocx(
    p,
    table(
      '<w:tr><w:trPr><w:trHeight w:val="1600" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r><w:t>MMMM</w:t></w:r></w:p></w:tc></w:tr>',
      '<w:tblStyle w:val="T"/>',
      [6000],
    ),
    styles,
  );
  await captureTable(p, info, 2771);
  const found = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    const green = { left: c.width, right: 0, top: c.height };
    let fill = 0;
    for (let i = 0; i < px.length; i += 4) {
      const x = (i / 4) % c.width;
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (r === 0xcc && g === 0xe5 && b === 0xff) fill++;
      if (g > 80 && r < 60 && b < 60) {
        green.left = Math.min(green.left, x);
        green.right = Math.max(green.right, x);
        green.top = Math.min(green.top, Math.floor(i / 4 / c.width));
      }
    }
    return {
      fill: fill / (scale * scale),
      middle: (green.left + green.right) / 2 / scale,
      top: green.top / scale,
    };
  });
  // The cell spans x 54..354 and y 54..134.
  expect(found.fill).toBeGreaterThan(20000);
  expect(Math.abs(found.middle - 204)).toBeLessThan(4);
  expect(found.top).toBeGreaterThan(115);
  expect(await inkLines(canvas)).toHaveLength(0);
});
