import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3737 paints a linked table background image and a pattern behind unfilled cells", async ({
  page,
}, info) => {
  const image = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("No canvas");
    ctx.fillStyle = "#008844";
    ctx.fillRect(0, 0, 16, 32);
    ctx.fillStyle = "#FFBB33";
    ctx.fillRect(16, 0, 16, 32);
    return c.toDataURL().split(",")[1] ?? "";
  });
  const id = "{BE3ED631-966C-4EF2-96FD-B093547AC862}";
  const bgPart = `<a:tblStyleLst><a:tblStyle styleId="${id}"><a:tblBg><a:fill><a:blipFill><a:blip r:embed="img"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></a:fill></a:tblBg></a:tblStyle></a:tblStyleLst>`;
  const cells = row(cell("", "<a:noFill/>") + cell("") + cell("", fill("8844AA")), 80);
  const picTable = table(
    cells,
    [75, 75, 50],
    80,
    `<a:tblPr><a:tableStyleId>${id}</a:tableStyleId></a:tblPr>`,
  );
  const patternFill =
    '<a:pattFill prst="horz"><a:fgClr><a:srgbClr val="0000FF"/></a:fgClr><a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill>';
  const patTable = table(cells, [75, 75, 50], 80, `<a:tblPr>${patternFill}</a:tblPr>`).replace(
    'x="508000"',
    'x="3810000"',
  );
  const canvas = await openSlide(page, picTable + patTable, {
    "ppt/tableStyles.xml": Buffer.from(bgPart),
    "ppt/_rels/tableStyles.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="img" Target="media/style.png"/></Relationships>',
    ),
    "ppt/media/style.png": Buffer.from(image, "base64"),
    "ppt/slides/_rels/slide1.xml.rels": Buffer.from(
      '<Relationships><Relationship Id="img" Target="../media/not-present.png"/></Relationships>',
    ),
  });
  expect(
    await canvas.evaluate(pixels, [
      [70, 70],
      [172, 70],
      [215, 70],
      [480, 70],
    ]),
  ).toEqual([
    [0, 136, 68, 255],
    [255, 187, 51, 255],
    [136, 68, 170, 255],
    [136, 68, 170, 255],
  ]);
  const stripe = await canvas.evaluate(
    pixels,
    Array.from({ length: 50 }, (_, y) => [390, 50 + y]),
  );
  expect(stripe.some(([r, , b]) => (r ?? 255) < 30 && (b ?? 0) > 230)).toBe(true);
  expect(stripe.some(([r, g, b]) => [r, g, b].every((v) => (v ?? 0) > 230))).toBe(true);
  await captureSlide(page, info, 3737);
});
