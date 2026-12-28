import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2691 inline and linked style backgrounds show only beneath unfilled cells", async ({
  page,
}, info) => {
  const id = "{12345678-1234-1234-1234-123456789ABC}";
  const background = `<a:tblBg><a:fill>${fill("11AA66")}</a:fill></a:tblBg>`;
  const format = `<a:wholeTbl><a:tcStyle><a:fill>${fill("0000FF")}</a:fill></a:tcStyle></a:wholeTbl>`;
  const inline = `<a:tableStyle>${format}${background}</a:tableStyle>`;
  const linked = `<a:tableStyleId>${id}</a:tableStyleId>`;
  const body = row(cell("", "<a:noFill/>") + cell(""), 65);
  const positioned = (x: number, props: string) =>
    table(body, [55, 55], 65, `<a:tblPr>${props}</a:tblPr>`).replace(
      'x="508000"',
      `x="${x * 12700}"`,
    );
  const content =
    shape(35, 35, fill("CC0033"), "rect", 535, 75) +
    positioned(40, inline) +
    positioned(175, linked) +
    positioned(310, fill("DD9911") + linked) +
    positioned(445, `<a:noFill/>${inline}`);
  const canvas = await openSlide(page, content, {
    "ppt/tableStyles.xml": Buffer.from(
      `<a:tblStyleLst><a:tblStyle styleId="${id}">${format}${background}</a:tblStyle></a:tblStyleLst>`,
    ),
  });
  expect(
    await canvas.evaluate(pixels, [
      [65, 70],
      [120, 70],
      [200, 70],
      [255, 70],
      [335, 70],
      [390, 70],
      [470, 70],
      [525, 70],
    ]),
  ).toEqual([
    [17, 170, 102, 255],
    [0, 0, 255, 255],
    [17, 170, 102, 255],
    [0, 0, 255, 255],
    [221, 153, 17, 255],
    [0, 0, 255, 255],
    [204, 0, 51, 255],
    [0, 0, 255, 255],
  ]);
  await captureSlide(page, info, 2691);
});
