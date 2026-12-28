import { expect, it } from "vitest";
import {
  parseGradientFill,
  parseThemeColors,
  resolveDrawingColor,
} from "../../src/adapters/pptx/pptx-theme.js";

it("#2695 accepts literal percentages in drawing color channels and transformations", () => {
  const theme = parseThemeColors("");
  const color = (xml: string) => resolveDrawingColor(xml, theme);
  expect(color('<a:scrgbClr r="0%" g="50%" b="0%"/>')).toBe("#00bc00");
  expect(color('<a:hslClr hue="7200000" sat="100%" lum="50%"/>')).toBe("#00ff00");
  expect(color('<a:srgbClr val="FF0000"><a:alpha val=" 50% "/></a:srgbClr>')).toBe(
    "rgba(255, 0, 0, 0.5)",
  );
  expect(
    color('<a:schemeClr val="accent2"><a:lumMod val="60%"/><a:lumOff val="40%"/></a:schemeClr>'),
  ).toBe(
    color(
      '<a:schemeClr val="accent2"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr>',
    ),
  );
  const grad = parseGradientFill(
    '<a:gradFill><a:gsLst><a:gs pos="25%"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="90%"><a:srgbClr val="0000FF"/></a:gs></a:gsLst></a:gradFill>',
    theme,
  );
  expect(grad?.stops.map((stop) => stop.pos)).toEqual([0.25, 0.9]);
});
