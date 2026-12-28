import { expect, test } from "@playwright/test";
import { captureSlide, cell, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3378 the style reference paints the cell fill and its left border", async ({
  page,
}, info) => {
  const ph = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const theme = `<a:theme><a:themeElements><a:fmtScheme><a:fillStyleLst>${ph}</a:fillStyleLst><a:lnStyleLst><a:ln w="76200">${ph}</a:ln></a:lnStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
  const refs =
    '<a:tcBdr><a:left><a:lnRef idx="1"><a:srgbClr val="662288"/></a:lnRef></a:left></a:tcBdr><a:fillRef idx="1"><a:srgbClr val="22AA44"/></a:fillRef>';
  const props = `<a:tblPr><a:tableStyle><a:wholeTbl><a:tcStyle>${refs}</a:tcStyle></a:wholeTbl></a:tableStyle></a:tblPr>`;
  const canvas = await openSlide(
    page,
    table(row(cell("Theme") + cell("Direct", "<a:noFill/>"), 80), [110, 110], 80, props),
    {
      "ppt/theme/theme1.xml": Buffer.from(theme),
    },
  );
  expect(
    await canvas.evaluate(pixels, [
      [41, 80],
      [90, 80],
      [210, 80],
    ]),
  ).toEqual([
    [102, 34, 136, 255],
    [34, 170, 68, 255],
    [255, 255, 255, 255],
  ]);
  await captureSlide(page, info, 3378);
});
