import { describe, expect, it } from "vitest";
import { mergeRunCharStyle } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseRunStyle } from "../../src/adapters/docx/docx-xml.js";

const { styles } = parseStylesWithDefaults(
  '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:b/><w:i/><w:caps/></w:rPr></w:style>' +
    '<w:style w:type="character" w:styleId="C"><w:rPr><w:b/><w:i/><w:caps/><w:strike/></w:rPr></w:style>',
);
const run = (rPr: string) => parseRunStyle(rPr, mergeRunCharStyle(rPr, styles, styles.get("P")));

describe("DOCX toggle properties of paragraph and character styles (#2571)", () => {
  it("cancels a toggle set by both", () => {
    const style = run('<w:rStyle w:val="C"/>');
    expect([style.bold, style.italic, style.caps, style.strike]).toEqual([
      false,
      false,
      undefined,
      true,
    ]);
  });

  it("keeps direct formatting above the styles", () => {
    expect(run('<w:rStyle w:val="C"/><w:b/>').bold).toBe(true);
  });
});
