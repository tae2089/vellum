import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels, shape } from "./shape-fixture";

test("#2749 quick style draws the theme gradient, dashed outline, and shadow", async ({
  page,
}, info) => {
  const theme = `<a:theme><a:themeElements><a:fmtScheme>
  <a:fillStyleLst><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000CC"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill></a:fillStyleLst>
  <a:lnStyleLst><a:ln w="50800"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="dash"/></a:ln></a:lnStyleLst>
  <a:effectStyleLst><a:effectStyle><a:effectLst><a:outerShdw dist="152400" dir="0" blurRad="0"><a:schemeClr val="phClr"/></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst>
</a:fmtScheme></a:themeElements></a:theme>`;
  const refs = `<p:style><a:fillRef idx="1"><a:srgbClr val="C00000"/></a:fillRef><a:lnRef idx="1"><a:srgbClr val="102030"/></a:lnRef><a:effectRef idx="1"><a:srgbClr val="505050"/></a:effectRef></p:style>`;
  const xml = shape(40, 40, "", "rect", 160, 100).replace("</p:sp>", `${refs}</p:sp>`);
  const canvas = await openSlide(page, xml, { "ppt/theme/theme1.xml": Buffer.from(theme) });
  const colors = await canvas.evaluate(pixels, [
    [54, 90],
    [186, 90],
    [45, 39],
    [65, 39],
    [207, 93],
    [222, 93],
  ]);
  expect(colors[0]?.[0]).toBeGreaterThan(150);
  expect(colors[1]?.[2]).toBeGreaterThan(150);
  expect(colors[2]).toEqual([16, 32, 48, 255]);
  expect(colors[3]).not.toEqual(colors[2]);
  expect(colors[4]).toEqual([80, 80, 80, 255]);
  expect(colors[5]).toEqual([255, 255, 255, 255]);
  await captureSlide(page, info, 2749);
});
