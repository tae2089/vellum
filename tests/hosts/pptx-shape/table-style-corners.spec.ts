import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3377 custom styles paint four corner cells over the ordinary row style", async ({
  page,
}, info) => {
  const pairs = [
    ["wholeTbl", "FFFFFF"],
    ["firstRow", "EEEEBB"],
    ["nwCell", "EE0022"],
    ["neCell", "FF9900"],
    ["swCell", "2299EE"],
    ["seCell", "8855AA"],
  ];
  const style = pairs
    .map(
      ([tag, color]) =>
        `<a:${tag}><a:tcStyle><a:fill>${fill(color ?? "")}</a:fill></a:tcStyle></a:${tag}>`,
    )
    .join("");
  const props = `<a:tblPr firstRow="1" lastRow="1" firstCol="1" lastCol="1"><a:tableStyle>${style}</a:tableStyle></a:tblPr>`;
  const cells =
    row(cell("A") + cell("B") + cell("C"), 60) + row(cell("D") + cell("E") + cell("F"), 60);
  const canvas = await openSlide(page, table(cells, [80, 80, 80], 120, props));
  expect(
    await canvas.evaluate(pixels, [
      [85, 78],
      [165, 78],
      [245, 78],
      [85, 138],
      [165, 138],
      [245, 138],
    ]),
  ).toEqual([
    [238, 0, 34, 255],
    [238, 238, 187, 255],
    [255, 153, 0, 255],
    [34, 153, 238, 255],
    [255, 255, 255, 255],
    [136, 85, 170, 255],
  ]);
  await captureSlide(page, info, 3377);
});
