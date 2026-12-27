import { expect, test } from "@playwright/test";
import { captureSlide, fill, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2741 pentagon has an upward tip rather than the homePlate side tip", async ({
  page,
}, info) => {
  const canvas = await openSlide(
    page,
    shape(40, 40, fill("0078D7"), "pentagon") + shape(140, 40, fill("0078D7"), "homePlate"),
  );
  const blue = [0, 120, 215, 255];
  expect(
    await canvas.evaluate(pixels, [
      [48, 48],
      [80, 48],
      [80, 110],
      [148, 48],
    ]),
  ).toEqual([[255, 255, 255, 255], blue, blue, blue]);
  await captureSlide(page, info, 2741);
});
