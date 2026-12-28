import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

test("DOCX line numbers honour a distance written in centimetres #2991", async ({
  page: p,
}, info) => {
  const canvas = await openDocx(
    p,
    '<w:p><w:r><w:t>HHHH</w:t></w:r></w:p><w:sectPr><w:pgMar w:left="1440"/><w:lnNumType w:countBy="1" w:distance="1cm"/></w:sectPr>',
  );
  await captureTable(p, info, 2991);
  // Right edge of the (grey) number: the last painted column left of the 72pt margin.
  const right = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    const width = Math.floor(70 * scale);
    const px = ctx.getImageData(0, 0, width, Math.round(100 * scale)).data;
    let edge = -1;
    for (let i = 0; i < px.length; i += 4) if (px[i] < 200) edge = Math.max(edge, (i / 4) % width);
    return edge / scale;
  });
  const expected = 72 - 72 / 2.54;
  expect(Math.abs(right - expected)).toBeLessThan(3);
});
