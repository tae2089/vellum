import { describe, expect, it } from "vitest";
import {
  formatPageNumber,
  pageNumberFormatWarnings,
} from "../../src/adapters/docx/docx-header-footer.js";

describe("#2824 section page number formats", () => {
  it("formats the Korean, circled, full-width and dashed styles", () => {
    const cases: [string, number, string][] = [
      ["numberInDash", 3, "- 3 -"],
      ["decimalEnclosedCircle", 4, "④"],
      ["ganada", 5, "마"],
      ["chosung", 6, "ㅂ"],
      ["koreanDigital", 7, "칠"],
      ["ideographDigital", 12, "一二"],
      ["decimalFullWidth", 12, "１２"],
      ["upperLetter", 27, "AA"],
      ["lowerRoman", 4, "iv"],
    ];
    for (const [format, value, label] of cases) expect(formatPageNumber(value, format)).toBe(label);
  });

  it("warns once for each format it cannot show", () => {
    const setups = ["thaiNumbers", "thaiNumbers", "ganada", "numberInDash", undefined].map(
      (pageNumberFormat) => ({ pageNumberFormat }),
    );
    expect(pageNumberFormatWarnings(setups)).toEqual([
      'Unsupported DOCX page number format "thaiNumbers" — falling back to decimal.',
    ]);
    expect(formatPageNumber(3, "thaiNumbers")).toBe("3");
  });
});
