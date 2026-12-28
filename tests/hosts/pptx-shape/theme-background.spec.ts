import { expect, test } from "@playwright/test";
import { captureSlide, openSlide } from "../pptx-table-fixture";
import { pixels } from "./shape-fixture";

test("#2750 a background reference paints its indexed vertical theme gradient", async ({
  page,
}, info) => {
  const theme =
    '<a:theme><a:themeElements><a:fmtScheme><a:bgFillStyleLst><a:noFill/><a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000CC"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';
  const canvas = await openSlide(
    page,
    "",
    { "ppt/theme/theme1.xml": Buffer.from(theme) },
    '<p:bg><p:bgRef idx="1002"><a:srgbClr val="C00000"/></p:bgRef></p:bg>',
  );
  const sample = await canvas.evaluate(pixels, [
    [360, 40],
    [360, 365],
  ]);
  expect(sample[0]?.[0]).toBeGreaterThan(150);
  expect(sample[1]?.[2]).toBeGreaterThan(150);
  expect(sample[1]?.[0]).toBeLessThan(45);
  await captureSlide(page, info, 2750);
});
