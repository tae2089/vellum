import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2615 draws round, bevel, and miter corners and clips inside-aligned strokes", async ({
  page,
}, info) => {
  const cases = [
    ["round", ""],
    ["bevel", ""],
    ["miter", ""],
    ["miter", 'algn="in"'],
  ];
  const canvas = await openSlide(
    page,
    cases
      .map(([join, align], i) =>
        shape(
          40 + 120 * i,
          40,
          `<a:noFill/><a:ln w="254000" ${align}>${fill("C00000")}<a:${join}/></a:ln>`,
          "rect",
          80,
          80,
        ),
      )
      .join(""),
  );
  const red = [192, 0, 0, 255];
  const white = [255, 255, 255, 255];
  const samples = await canvas.evaluate(pixels, [
    [34, 34],
    [154, 34],
    [273, 33],
    [393, 80],
    [405, 80],
    [415, 80],
    [427, 80],
  ]);
  expect(samples).toEqual([red, white, red, white, red, red, white]);
  await captureSlide(page, info, 2615);
});
