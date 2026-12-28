import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2663 a line shape renders open diagonals, dashes and an arrow end", async ({
  page,
}, info) => {
  const line = (props = "") => `<a:ln w="50800">${fill("C00000")}${props}</a:ln>`;
  const canvas = await openSlide(
    page,
    [
      shape(40, 40, line(), "line", 120, 80),
      shape(200, 40, line(), "line", 120, 80, 'flipV="1"'),
      shape(360, 40, line(), "lineInv", 120, 80),
      shape(40, 180, line('<a:prstDash val="dashDot"/>'), "line", 120, 0),
      shape(40, 230, line('<a:tailEnd type="triangle"/>'), "line", 120, 0),
    ].join(""),
  );
  const red = [192, 0, 0, 255];
  const white = [255, 255, 255, 255];
  const colors = await canvas.evaluate(pixels, [
    [70, 60],
    [70, 40],
    [230, 100],
    [230, 60],
    [390, 100],
    [390, 60],
    [49, 180],
    [65, 180],
    [149, 234],
  ]);
  expect(colors).toEqual([red, white, red, white, red, white, red, white, red]);
  await captureSlide(page, info, 2663);
});
