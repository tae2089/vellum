import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2485 group fill samples a shared gradient rather than restarting at each child", async ({
  page,
}, info) => {
  const gradient =
    '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
  const group = `<p:grpSp><p:grpSpPr><a:xfrm><a:off x="508000" y="508000"/><a:ext cx="2540000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1270000"/></a:xfrm>${gradient}</p:grpSpPr>${shape(0, 0, "<a:grpFill/>", "rect", 100, 100)}${shape(100, 0, "<a:grpFill/>", "rect", 100, 100)}</p:grpSp>`;
  const canvas = await openSlide(page, group);
  const colors = await canvas.evaluate(pixels, [
    [50, 90],
    [139, 90],
    [140, 90],
    [230, 90],
  ]);
  expect(colors[0]?.[0]).toBeGreaterThan(230);
  expect(Math.abs((colors[1]?.[0] ?? 0) - (colors[2]?.[0] ?? 0))).toBeLessThan(5);
  expect(colors[3]?.[2]).toBeGreaterThan(230);
  await captureSlide(page, info, 2485);
});
