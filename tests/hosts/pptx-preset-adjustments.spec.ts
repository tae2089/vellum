import { expect, test } from "@playwright/test";
import { colors, shape } from "./pptx-shape-fixture";
import { captureSlide, fill, openSlide } from "./pptx-table-fixture";

test("PPTX avLst changes roundRect corners and arrow shaft/head geometry #2447", async ({
  page: p,
}, info) => {
  const round = shape(40, fill("FF0000"), "roundRect", '<a:gd name="adj" fmla="val 50000"/>');
  const arrow = shape(
    240,
    fill("0000FF"),
    "rightArrow",
    '<a:gd name="adj1" fmla="val 80000"/><a:gd name="adj2" fmla="val 20000"/>',
  );
  const canvas = await openSlide(p, round + arrow);
  await captureSlide(p, info, 2447);
  expect(
    await colors(canvas, [
      [48, 48],
      [90, 48],
      [252, 56],
      [348, 56],
      [348, 45],
      [390, 47],
    ]),
  ).toEqual([
    [255, 255, 255],
    [255, 0, 0],
    [0, 0, 255],
    [0, 0, 255],
    [255, 255, 255],
    [255, 255, 255],
  ]);
});
