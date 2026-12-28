import { expect, test } from "@playwright/test";
import { captureSlide, cell, fill, openSlide, row, table } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#3375 three cells reveal one table-wide gradient beneath them, except a solid cell", async ({
  page,
}, info) => {
  const grad =
    '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
  const props = `<a:tblPr><a:tableStyle><a:tblBg><a:fill>${grad}</a:fill></a:tblBg></a:tableStyle></a:tblPr>`;
  const body = row(cell("", "<a:noFill/>") + cell("") + cell("") + cell("", fill("11AA66")), 80);
  const canvas = await openSlide(page, table(body, [80, 80, 80, 80], 80, props));
  const [first, nearLeft, nearRight, middle, last, solid] = await canvas.evaluate(pixels, [
    [55, 80],
    [118, 80],
    [122, 80],
    [160, 80],
    [267, 80],
    [310, 80],
  ]);
  expect(first?.[0]).toBeGreaterThan(230);
  expect(first?.[2]).toBeLessThan(30);
  expect(Math.abs((nearLeft?.[0] ?? 0) - (nearRight?.[0] ?? 255))).toBeLessThan(12);
  expect(middle?.[0]).toBeGreaterThan(last?.[0] ?? 255);
  expect(last?.[2]).toBeGreaterThan(165);
  expect(solid).toEqual([17, 170, 102, 255]);
  await captureSlide(page, info, 3375);
});
