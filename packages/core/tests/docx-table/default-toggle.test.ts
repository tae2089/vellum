import { describe, expect, it } from "vitest";
import { mergeRunCharStyle } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";

const style = (type: string, id: string, rPr: string) =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:rPr>${rPr}</w:rPr></w:style>`;

function bold(defaults: string, paragraph: string, character: string) {
  const { styles } = parseStylesWithDefaults(
    `<w:styles><w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults>${style("paragraph", "P", paragraph)}${style("character", "C", character)}</w:styles>`,
  );
  return mergeRunCharStyle('<w:rStyle w:val="C"/>', styles, styles.get("P"))?.bold ?? false;
}

describe("DOCX toggle from the document defaults (#3440)", () => {
  it("stays on under a character style that says nothing of it", () => {
    expect(bold("<w:b/>", "", '<w:color w:val="FF0000"/>')).toBe(true);
    expect(bold("<w:b/>", "", '<w:b w:val="0"/>')).toBe(false);
  });

  it("still cancels out between the paragraph and the character style", () => {
    expect(bold("", "<w:b/>", "<w:b/>")).toBe(false);
    expect(bold("", "<w:b/>", "")).toBe(true);
  });
});
