import { describe, expect, it } from "vitest";
import { parseRunStyle } from "../../src/adapters/docx/docx-table/run-style.js";
import { applyDocxTheme } from "../../src/adapters/docx/docx-table/theme.js";

const theme =
  '<a:theme><a:themeElements><a:clrScheme><a:dk1><a:srgbClr val="000000"/></a:dk1><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme></a:themeElements></a:theme>';
const solid = (color: string) =>
  `<w14:textFill><w14:solidFill>${color}</w14:solidFill></w14:textFill>`;
const style = (rPr: string) => parseRunStyle(applyDocxTheme(rPr, theme));

describe("DOCX text fill colours (#3452)", () => {
  it("takes theme colours, with or without children", () => {
    for (const color of [
      '<w14:schemeClr w14:val="accent1"/>',
      '<w14:schemeClr w14:val="accent1"><w14:lumMod w14:val="75000"/></w14:schemeClr>',
    ])
      expect(style(solid(color))).toMatchObject({ color: "#4472c4", textFillColor: "#4472c4" });
    expect(style(solid('<w14:schemeClr w14:val="tx1"/>')).textFillColor).toBe("#000000");
  });

  it("keeps the transparency of a fill and of a glow", () => {
    const faded = '<w14:srgbClr w14:val="FF0000"><w14:alpha w14:val="20000"/></w14:srgbClr>';
    expect(style(solid(faded))).toMatchObject({ color: "#ff0000", textFillColor: "#ff0000cc" });
    expect(style(`<w14:glow w14:rad="63500">${faded}</w14:glow>`).glow?.color).toBe("#ff0000cc");
  });

  it("shows a gradient fill in its first colour", () => {
    const stops =
      '<w14:gsLst><w14:gs w14:pos="0"><w14:schemeClr w14:val="accent1"/></w14:gs><w14:gs w14:pos="100000"><w14:srgbClr w14:val="FF0000"/></w14:gs></w14:gsLst>';
    expect(
      style(`<w14:textFill><w14:gradFill>${stops}</w14:gradFill></w14:textFill>`).textFillColor,
    ).toBe("#4472c4");
  });

  it("leaves a run without a fill alone", () => {
    expect(style("<w14:textFill><w14:noFill/></w14:textFill>").textFillColor).toBeUndefined();
    expect(style(solid('<w14:srgbClr w14:val="00FF00"/>')).textFillColor).toBe("#00ff00");
  });
});
