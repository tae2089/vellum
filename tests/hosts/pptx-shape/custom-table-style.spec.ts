import { expect, test } from "@playwright/test";
import { captureSlide, cell, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

const style = `<a:tblStyle styleId="{00000000-0000-0000-0000-000000002691}">
  <a:wholeTbl>
    <a:tcTxStyle><a:srgbClr val="780098"/></a:tcTxStyle>
    <a:tcStyle>
      <a:tcBdr><a:insideH><a:ln w="25400"><a:solidFill><a:srgbClr val="008700"/></a:solidFill></a:ln></a:insideH></a:tcBdr>
      <a:fill><a:solidFill><a:srgbClr val="FFF2CC"/></a:solidFill></a:fill>
    </a:tcStyle>
  </a:wholeTbl>
  <a:firstRow><a:tcTxStyle b="on"><a:srgbClr val="FFFFFF"/></a:tcTxStyle>
    <a:tcStyle><a:fill><a:solidFill><a:srgbClr val="C00000"/></a:solidFill></a:fill></a:tcStyle>
  </a:firstRow>
</a:tblStyle>`;

test("#2691 imported and inline table styles paint fills, text, and interior borders", async ({
  page,
}, info) => {
  const rows = row(cell("HEADER")) + row(cell("BODY"));
  const linked = table(
    rows,
    [140],
    80,
    '<a:tblPr firstRow="1"><a:tableStyleId>{00000000-0000-0000-0000-000000002691}</a:tableStyleId></a:tblPr>',
  );
  const inline = table(
    rows,
    [140],
    80,
    `<a:tblPr firstRow="1">${style.replaceAll("a:tblStyle", "a:tableStyle")}</a:tblPr>`,
  ).replace('x="508000"', 'x="2540000"');
  const files = { "ppt/tableStyles.xml": Buffer.from(`<a:tblStyleLst>${style}</a:tblStyleLst>`) };
  const canvas = await openSlide(page, linked + inline, files);
  expect(
    await canvas.evaluate(pixels, [
      [100, 65],
      [100, 80],
      [100, 105],
      [260, 65],
      [260, 80],
      [260, 105],
    ]),
  ).toEqual([
    [192, 0, 0, 255],
    [0, 135, 0, 255],
    [255, 242, 204, 255],
    [192, 0, 0, 255],
    [0, 135, 0, 255],
    [255, 242, 204, 255],
  ]);
  const purple = await canvas.evaluate((c: HTMLCanvasElement) => {
    const scale = c.width / 720;
    const region = c
      .getContext("2d")
      ?.getImageData(
        Math.round(44 * scale),
        Math.round(83 * scale),
        Math.round(44 * scale),
        Math.round(17 * scale),
      ).data;
    if (!region) return false;
    for (let i = 0; i < region.length; i += 4) {
      if (
        (region[i] ?? 255) < 180 &&
        (region[i + 2] ?? 0) > (region[i] ?? 255) + 12 &&
        (region[i + 1] ?? 255) < 60
      )
        return true;
    }
    return false;
  });
  expect(purple).toBe(true);
  await captureSlide(page, info, 2691);
});
