import { describe, expect, it } from "vitest";
import { mergeRunCharStyle } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";

const { styles } = parseStylesWithDefaults(
  '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:vanish/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="P"/></w:style>' +
    '<w:style w:type="character" w:styleId="C"><w:rPr><w:vanish/></w:rPr></w:style>',
);

describe("DOCX hidden text from styles (#2760)", () => {
  it("is carried by paragraph, derived and character styles", () => {
    expect(styles.get("P")?.vanish).toBe(true);
    expect(styles.get("Child")?.vanish).toBe(true);
    expect(mergeRunCharStyle('<w:rStyle w:val="C"/>', styles)?.vanish).toBe(true);
  });

  it("cancels out when both set it", () => {
    expect(mergeRunCharStyle('<w:rStyle w:val="C"/>', styles, styles.get("P"))?.vanish).toBe(false);
  });
});
