import { expect, it } from "vitest";
import { parseGradientFill, parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2658 parses signed gradient tile bounds and alternating flips", () => {
  const xml =
    '<a:gradFill flip="xy"><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/><a:tileRect l="-25%" r="50000" b="25%"/></a:gradFill>';
  expect(parseGradientFill(xml, parseThemeColors(""))).toMatchObject({
    tileRect: { l: -0.25, r: 0.5, t: 0, b: 0.25 },
    flip: "xy",
  });
});
