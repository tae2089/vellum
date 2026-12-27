import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2903 shade, tint and scRGB match equivalent sRGB swatches", async ({ page }, info) => {
  const colors = [
    '<a:srgbClr val="4472C4"><a:shade val="50000"/></a:srgbClr>',
    '<a:srgbClr val="2F528F"/>',
    '<a:scrgbClr r="50000" g="50000" b="50000"/>',
    '<a:srgbClr val="000000"><a:tint val="50000"/></a:srgbClr>',
    '<a:srgbClr val="BCBCBC"/>',
  ];
  const canvas = await openSlide(
    page,
    colors
      .map((color, i) => shape(40 + i * 100, 40, `<a:solidFill>${color}</a:solidFill>`))
      .join(""),
  );
  expect(
    await canvas.evaluate(pixels, [
      [80, 80],
      [180, 80],
      [280, 80],
      [380, 80],
      [480, 80],
    ]),
  ).toEqual([
    [47, 82, 143, 255],
    [47, 82, 143, 255],
    [188, 188, 188, 255],
    [188, 188, 188, 255],
    [188, 188, 188, 255],
  ]);
  await captureSlide(page, info, 2903);
});
