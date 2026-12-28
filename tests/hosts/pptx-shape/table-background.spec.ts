import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2850 PPTX table background shows behind unpainted cells", async ({ page }, info) => {
  const props = `<a:tblPr>${fill("FFC7CE")}</a:tblPr>`;
  const cells = ["", "<a:noFill/>", fill("008700")].map((v) => cell("", v)).join("");
  const canvas = await openSlide(page, table(row(cells), [80, 80, 80], 40, props));
  expect(
    await canvas.evaluate(pixels, [
      [80, 60],
      [160, 60],
      [240, 60],
      [320, 60],
    ]),
  ).toEqual([
    [255, 199, 206, 255],
    [255, 199, 206, 255],
    [0, 135, 0, 255],
    [255, 255, 255, 255],
  ]);
  await captureSlide(page, info, 2850);
});
