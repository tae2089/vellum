import { describe, expect, it } from "vitest";
import { parseThemeColors, resolveDrawingColor } from "../../src/adapters/pptx/pptx-theme.js";

describe("#2903 DrawingML linear RGB", () => {
  const theme = parseThemeColors("");
  it("computes shades and tints in linear light", () => {
    const color = (val: string, transform: string) =>
      resolveDrawingColor(`<a:srgbClr val="${val}">${transform}</a:srgbClr>`, theme);
    expect(color("4472C4", '<a:shade val="50000"/>')).toBe("#2f528f");
    expect(color("5B9BD5", '<a:shade val="50000"/>')).toBe("#41719c");
    expect(color("000000", '<a:tint val="50000"/>')).toBe("#bcbcbc");
    expect(color("000000", '<a:tint val="100000"/>')).toBe("#000000");
    expect(color("4472C4", '<a:shade val="50000"/><a:tint val="50000"/>')).toBe("#bec2d1");
  });

  it("encodes scRGB as sRGB after linear transforms", () => {
    const tag = '<a:scrgbClr r="50000" g="50000" b="50000"';
    expect(resolveDrawingColor(`${tag}/>`, theme)).toBe("#bcbcbc");
    expect(resolveDrawingColor(`${tag}><a:shade val="50000"/></a:scrgbClr>`, theme)).toBe(
      "#898989",
    );
  });
});
