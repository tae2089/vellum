import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2658 repeats a gradient inside the tile and mirrors the next tile on each axis", async ({
  page,
}, info) => {
  const grad = (flip: string, ang: number, side: string) =>
    `<a:gradFill flip="${flip}"><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="${ang}"/><a:tileRect ${side}="50000"/></a:gradFill>`;
  const canvas = await openSlide(
    page,
    shape(40, 40, grad("x", 0, "r"), "rect", 160, 80) +
      shape(220, 40, grad("none", 0, "r"), "rect", 160, 80) +
      shape(400, 40, grad("y", 5400000, "b"), "rect", 80, 160),
  );
  const colors = await canvas.evaluate(pixels, [
    [48, 80],
    [110, 80],
    [128, 80],
    [190, 80],
    [308, 80],
    [440, 48],
    [440, 110],
    [440, 128],
    [440, 190],
  ]);
  const redMinusBlue = colors.map(([r = 0, , b = 0]) => r - b);
  expect(redMinusBlue.map((d) => (d > 125 ? "red" : d < -125 ? "blue" : "mix"))).toEqual([
    "red",
    "blue",
    "blue",
    "red",
    "red",
    "red",
    "blue",
    "blue",
    "red",
  ]);
  await captureSlide(page, info, 2658);
});
