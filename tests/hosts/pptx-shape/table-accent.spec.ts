import { expect, test } from "@playwright/test";
import { captureSlide, cell, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2798 builtin medium table style follows the presentation theme accent", async ({
  page,
}, info) => {
  const props =
    '<a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr>';
  const canvas = await openSlide(page, table(row(cell("")).repeat(3), [120], 120, props), {
    "ppt/theme/theme1.xml": Buffer.from(
      '<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme></a:themeElements></a:theme>',
    ),
  });
  const colors = await canvas.evaluate(pixels, [
    [100, 60],
    [100, 100],
    [100, 140],
  ]);
  expect(colors[0]).toEqual([79, 129, 189, 255]);
  expect(colors.slice(1)).toEqual(
    expect.arrayContaining([
      [220, 230, 242, 255],
      [185, 205, 229, 255],
    ]),
  );
  await captureSlide(page, info, 2798);
});
