import { expect, test } from "@playwright/test";
import { colors, shape } from "./pptx-shape-fixture";
import { captureSlide, openSlide } from "./pptx-table-fixture";

const gradient = (kind: string) =>
  `<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:path path="${kind}"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path></a:gradFill>`;
test("PPTX circular and rectangular path gradients on shapes and slide #2450", async ({
  page: p,
}, info) => {
  const body = shape(40, gradient("rect")) + shape(520, gradient("circle"));
  const bg = `<p:bg><p:bgPr>${gradient("circle")}</p:bgPr></p:bg>`;
  const canvas = await openSlide(p, body, {}, bg);
  await captureSlide(p, info, 2450);
  const samples = await colors(canvas, [
    [120, 90],
    [120, 46],
    [120, 134],
    [160, 65],
    [600, 90],
    [600, 46],
    [640, 65],
    [360, 202],
    [360, 9],
    [360, 396],
  ]);
  const red = samples.map((a) => a[0]);
  expect(Math.abs(red[0] - red[1])).toBeGreaterThan(150);
  expect(Math.abs(red[1] - red[2])).toBeLessThan(12);
  expect(Math.abs(red[4] - red[5])).toBeGreaterThan(150);
  expect(Math.abs(red[3] - red[6])).toBeGreaterThan(30);
  expect(Math.abs(red[7] - red[8])).toBeGreaterThan(150);
  expect(Math.abs(red[8] - red[9])).toBeLessThan(12);
});
