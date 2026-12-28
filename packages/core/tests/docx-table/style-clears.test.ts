import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseRunStyle } from "../../src/adapters/docx/docx-xml.js";

const loud = parseStylesWithDefaults(
  '<w:style w:type="paragraph" w:styleId="L"><w:rPr><w:highlight w:val="yellow"/><w:color w:val="FF0000"/>' +
    '<w:bdr w:val="single" w:color="0000FF"/><w:spacing w:val="100"/><w:shd w:val="clear" w:fill="00FF00"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Q"><w:basedOn w:val="L"/><w:rPr><w:highlight w:val="none"/><w:color w:val="auto"/><w:bdr w:val="nil"/><w:spacing w:val="0"/></w:rPr></w:style>',
).styles;
const clear =
  '<w:highlight w:val="none"/><w:color w:val="auto"/><w:bdr w:val="nil"/><w:spacing w:val="0"/><w:shd w:val="clear" w:fill="auto"/>';

describe("DOCX run formatting cleared over a style (#2769)", () => {
  it("lets none, auto, nil and zero override the style", () => {
    const style = parseRunStyle(clear, loud.get("L"));
    expect(style).toMatchObject({ highlight: null, color: "#111827" });
    expect(style.textBorder).toBeUndefined();
    expect(style.charSpacingPt).toBeUndefined();
    expect(style.shading).toBeUndefined();
  });

  it("clears them in a derived style too", () => {
    const style = parseRunStyle("", loud.get("Q"));
    expect(style).toMatchObject({ highlight: null, color: "#111827" });
    expect(style.textBorder).toBeUndefined();
    expect(style.charSpacingPt).toBeUndefined();
  });
});
