import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

describe("DOCX repeated header rows (#2943)", () => {
  it("hands the repeated header lines on, marked as repeats", () => {
    const header = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${xmlCell("head")}</w:tr>`;
    const { pages } = layoutRows(xmlTable(header + `<w:tr>${xmlCell("row")}</w:tr>`.repeat(8)), 50);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages.slice(1)) {
      expect(page.lines[0]?.isRepeatedHeader).toBe(true);
      expect(page.lines.filter((line) => line.isRepeatedHeader)).toHaveLength(1);
    }
    expect(pages[0]?.lines.some((line) => line.isRepeatedHeader)).toBe(false);
  });
});
