import { describe, expect, it } from "vitest";
import { parseExtraRunProps } from "../../src/adapters/docx/docx-style-props.js";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseRunStyle } from "../../src/adapters/docx/docx-xml.js";

describe('DOCX ST_OnOff "off" (#2696)', () => {
  it("turns direct run toggles off", () => {
    const style = parseRunStyle('<w:b w:val="off"/><w:caps w:val="off"/>', {
      headingLevel: null,
      bold: true,
      caps: true,
    });
    expect([style.bold, style.caps]).toEqual([false, undefined]);
  });

  it("turns style toggles off over the base style", () => {
    const { styles } = parseStylesWithDefaults(
      `<w:style w:type="paragraph" w:styleId="Loud"><w:rPr><w:b/><w:i/><w:caps/><w:smallCaps/><w:strike/></w:rPr><w:pPr><w:keepNext/></w:pPr></w:style>` +
        `<w:style w:type="paragraph" w:styleId="Quiet"><w:basedOn w:val="Loud"/><w:rPr><w:b w:val="off"/><w:i w:val="off"/><w:caps w:val="off"/><w:smallCaps w:val="off"/><w:strike w:val="off"/></w:rPr><w:pPr><w:keepNext w:val="off"/></w:pPr></w:style>`,
    );
    const quiet = styles.get("Quiet");
    expect(quiet).toMatchObject({ bold: false, italic: false, caps: false, strike: false });
    expect(quiet?.smallCaps).toBe(false);
  });

  it("reads underline off", () => {
    expect(parseExtraRunProps('<w:u w:val="off"/>').underline).toBe(false);
  });
});
