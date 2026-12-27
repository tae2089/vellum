import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2789 draws system highlight with or without a saved lastClr", async ({ page }, info) => {
  const canvas = await openSlide(
    page,
    [
      shape(40, 40, '<a:solidFill><a:sysClr val="highlight"/></a:solidFill>'),
      shape(140, 40, '<a:solidFill><a:sysClr val="highlight" lastClr="C00000"/></a:solidFill>'),
    ].join(""),
  );
  expect(
    await canvas.evaluate(pixels, [
      [80, 80],
      [180, 80],
    ]),
  ).toEqual([
    [0, 120, 215, 255],
    [192, 0, 0, 255],
  ]);
  await captureSlide(page, info, 2789);
});
