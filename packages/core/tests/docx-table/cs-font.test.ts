import { describe, expect, it } from "vitest";
import { parseRunStyle } from "../../src/adapters/docx/docx-table/run-style.js";

describe("DOCX complex-script font (#3441)", () => {
  const fonts = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Courier New"/>';
  const font = (rPr: string, inherited?: Parameters<typeof parseRunStyle>[1]) =>
    parseRunStyle(rPr, inherited).fontFamily;

  it("is the font of a right-to-left or complex-script run", () => {
    expect(font(`${fonts}<w:rtl/>`)).toBe("Courier New");
    expect(font(`${fonts}<w:cs/>`)).toBe("Courier New");
    expect(font(fonts)).toBe("Arial");
  });

  it("comes from the style too, and leaves runs without one alone", () => {
    const inherited = { headingLevel: null, fontFamily: "Arial", fontFamilyCs: "David" };
    expect(font("<w:rtl/>", inherited)).toBe("David");
    expect(font('<w:rFonts w:ascii="Verdana"/><w:rtl/>', inherited)).toBe("David");
    expect(font(`${fonts}<w:rtl/>`, inherited)).toBe("Courier New");
    expect(font('<w:rFonts w:ascii="Verdana"/><w:rtl/>')).toBe("Verdana");
  });
});
