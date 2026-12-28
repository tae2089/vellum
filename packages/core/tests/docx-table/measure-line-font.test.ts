import { describe, expect, it } from "vitest";
import { parseRunStyle } from "../../src/adapters/docx/docx-table/run-style.js";

const flag = (rPr: string) =>
  parseRunStyle(rPr, { headingLevel: null, fontFamily: "Calibri" }).measureLineFont;

describe("DOCX fonts named by the run itself (#3405)", () => {
  it("are marked for measuring, inherited ones are not", () => {
    for (const attr of ["ascii", "hAnsi", "eastAsia"])
      expect(flag(`<w:rFonts w:${attr}="Arial"/>`)).toBe(true);
    expect(flag("<w:b/>")).toBeUndefined();
    expect(flag('<w:rFonts w:hint="eastAsia"/>')).toBeUndefined();
  });
});
