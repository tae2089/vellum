import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2657 fixed gradients ignore shape rotation and flips", async ({ page }, info) => {
  const fill = (mode: string) =>
    `<a:gradFill rotWithShape="${mode}"><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>`;
  const canvas = await openSlide(
    page,
    shape(40, 40, fill("0"), "rect", 120, 120, 'rot="5400000"') +
      shape(200, 40, fill("1"), "rect", 120, 120, 'rot="5400000"') +
      shape(360, 40, fill("false"), "rect", 120, 120, 'flipH="1"'),
  );
  const colors = await canvas.evaluate(pixels, [
    [51, 100],
    [149, 100],
    [260, 51],
    [260, 149],
    [371, 100],
    [469, 100],
  ]);
  for (const [i, [r = 0, , b = 0]] of colors.entries()) {
    expect((r - b) * (i % 2 === 0 ? 1 : -1)).toBeGreaterThan(130);
  }
  await captureSlide(page, info, 2657);
});
