import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2797 distinguishes previously unsupported themed, light, medium, and dark families", async ({
  page,
}, info) => {
  const ids = [
    "D113A9D2-9D6B-4929-AA2D-F23B5EE8CBE7",
    "7E9639D4-E3E2-4D34-9284-5A2195B3D0D7",
    "1E171933-4619-4E11-9A3F-F7608DF75F80",
    "5202B0CA-FC54-4496-8BCA-5EF66A818D29",
  ];
  const content = ids
    .map((id, i) =>
      table(
        row(cell("") + cell("")).repeat(3),
        [65, 65],
        120,
        `<a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{${id}}</a:tableStyleId></a:tblPr>`,
      ).replace('x="508000"', `x="${(40 + 145 * i) * 12700}"`),
    )
    .join("");
  const files = {
    "ppt/theme/theme1.xml": Buffer.from(
      '<a:theme><a:themeElements><a:clrScheme><a:accent1><a:srgbClr val="C00000"/></a:accent1><a:accent4><a:srgbClr val="008744"/></a:accent4></a:clrScheme></a:themeElements></a:theme>',
    ),
  };
  const canvas = await openSlide(
    page,
    content,
    files,
    `<p:bg><p:bgPr>${fill("FFE39D")}</p:bgPr></p:bg>`,
  );
  expect(
    await canvas.evaluate(pixels, [
      [70, 60],
      [70, 100],
      [215, 100],
      [360, 60],
      [360, 100],
      [505, 60],
      [505, 100],
    ]),
  ).toEqual([
    [192, 0, 0, 255],
    [192, 0, 0, 255],
    [255, 227, 157, 255],
    [0, 135, 68, 255],
    [255, 255, 255, 255],
    [0, 0, 0, 255],
    [204, 204, 204, 255],
  ]);
  await captureSlide(page, info, 2797);
});
