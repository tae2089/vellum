import { describe, expect, it } from "vitest";
import { parseStylesWithDefaults } from "../../src/adapters/docx/docx-styles.js";
import { parseRunStyle } from "../../src/adapters/docx/docx-xml.js";

const summary = (rPr: string) => {
  const style = parseRunStyle(rPr);
  return [style.fontSize, style.bold, style.italic];
};

describe("DOCX complex-script run properties (#2600)", () => {
  it("takes szCs, bCs and iCs for right-to-left runs", () => {
    expect(summary('<w:rtl/><w:szCs w:val="48"/><w:bCs/><w:iCs/>')).toEqual([24, true, true]);
    expect(summary('<w:rtl/><w:sz w:val="48"/><w:b/><w:i/>')).toEqual([11, false, false]);
    expect(summary('<w:cs/><w:szCs w:val="48"/>')).toEqual([24, false, false]);
  });

  it("ignores them for other runs", () => {
    expect(summary('<w:rtl w:val="0"/><w:szCs w:val="48"/><w:bCs/>')).toEqual([11, false, false]);
  });

  it("reads them from styles", () => {
    const { styles } = parseStylesWithDefaults(
      '<w:style w:type="paragraph" w:styleId="H"><w:rPr><w:rtl/><w:sz w:val="20"/><w:szCs w:val="32"/><w:bCs/></w:rPr></w:style>',
    );
    const style = parseRunStyle("", styles.get("H"));
    expect([style.fontSize, style.bold]).toEqual([16, true]);
  });
});
