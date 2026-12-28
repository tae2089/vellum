import { describe, expect, it } from "vitest";
import { layoutRows, xmlTable } from "./layout-rows.js";

const cell = (count: number, vAlign = "") =>
  `<w:tc><w:tcPr>${vAlign ? `<w:vAlign w:val="${vAlign}"/>` : ""}</w:tcPr>${"<w:p><w:r><w:t>x</w:t></w:r></w:p>".repeat(count)}</w:tc>`;
/** Where the second column's lines stand on each page of a row split over 105pt pages. */
const tops = (vAlign: string, count = 1) =>
  layoutRows(xmlTable(`<w:tr>${cell(25)}${cell(count, vAlign)}</w:tr>`), 105).pages.map((page) =>
    page.lines.filter((line) => line.x >= 200).map((line) => line.y),
  );

describe("DOCX vertical alignment in a row split over pages (#3439)", () => {
  it("follows each page's piece", () => {
    // The first piece is 105pt tall; the one 10pt line stands at its bottom or middle.
    expect(tops("bottom")[0]).toEqual([95]);
    expect(tops("center")[0]).toEqual([47.5]);
  });

  it("aligns what runs on in the later pieces too, and leaves top cells alone", () => {
    const [first, second] = tops("bottom", 12);
    expect(first?.at(-1)).toBe(95);
    expect((second?.at(-1) ?? 0) + 10).toBeGreaterThan(50);
    expect(tops("")[0]).toEqual([0]);
  });
});
