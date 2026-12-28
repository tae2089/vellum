import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3376 custom gaps on a table cell border leave the slide showing through", async ({
  page,
}, info) => {
  const dash = '<a:custDash><a:ds d="400000" sp="200000"/></a:custDash>';
  const border = (kind: string) => `<a:lnT w="50800">${fill("CC1133")}${kind}</a:lnT>`;
  const body = row(
    cell("Custom", border(dash)) + cell("Solid", border('<a:prstDash val="solid"/>')),
    70,
  );
  const canvas = await openSlide(page, table(body, [180, 180], 70));
  expect(
    await canvas.evaluate(pixels, [
      [47, 40],
      [60, 40],
      [73, 40],
      [240, 40],
    ]),
  ).toEqual([
    [204, 17, 51, 255],
    [255, 255, 255, 255],
    [204, 17, 51, 255],
    [204, 17, 51, 255],
  ]);
  await captureSlide(page, info, 3376);
});
