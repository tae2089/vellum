import { expect, test } from "@playwright/test";
import { colors, shape } from "./pptx-shape-fixture";
import { captureSlide, fill, openSlide } from "./pptx-table-fixture";

test("PPTX double and gradient outlines remain visible #2451", async ({ page: p }, info) => {
  const border = shape(40, `<a:noFill/><a:ln w="76200" cmpd="dbl">${fill("FF0000")}</a:ln>`);
  const gradient = shape(
    280,
    '<a:noFill/><a:ln w="76200"><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></a:ln>',
  );
  const canvas = await openSlide(p, border + gradient);
  await captureSlide(p, info, 2451);
  const [outer, gap, inner, left, right] = await colors(canvas, [
    [120, 38],
    [120, 40],
    [120, 42],
    [290, 40],
    [430, 40],
  ]);
  expect(outer).toEqual([255, 0, 0]);
  expect(gap).toEqual([255, 255, 255]);
  expect(inner).toEqual([255, 0, 0]);
  expect(left[0] - left[2]).toBeGreaterThan(150);
  expect(right[2] - right[0]).toBeGreaterThan(150);
});
