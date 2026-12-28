import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";

describe("PPTX fonts in a shape list style #2751", () => {
  it("reads typefaces and tab settings like the placeholder styles do", () => {
    const style = parseShapeLstStyle(
      '<a:lvl1pPr defTabSz="457200"><a:defRPr><a:latin typeface="Courier New"/><a:ea typeface="Batang"/></a:defRPr></a:lvl1pPr>',
      new Map(),
    ).get(0);
    expect(style).toMatchObject({
      fontFamily: "Courier New",
      eastAsiaFont: "Batang",
      defTabSz: 36,
    });
  });

  it("keeps an outline fill from becoming the text color", () => {
    const style = parseShapeLstStyle(
      '<a:lvl1pPr><a:defRPr><a:ln><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></a:defRPr></a:lvl1pPr>',
      new Map(),
    ).get(0);
    expect(style?.color).toBeUndefined();
  });
});
