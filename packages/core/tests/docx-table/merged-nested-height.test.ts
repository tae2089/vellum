import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const inner = xmlTable(`<w:tr>${xmlCell("n")}</w:tr>`.repeat(6));
const restart = `<w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>${inner}<w:p/></w:tc>`;
const rows = (merged: string) =>
  `<w:tr>${merged}${xmlCell("r0")}</w:tr><w:tr>${xmlCell("", "<w:vMerge/>")}${xmlCell("r1")}</w:tr>`;

describe("DOCX vertical merge holding a nested table (#3433)", () => {
  it("spreads its height over the merged rows", () => {
    const { pages, end } = layoutRows(xmlTable(rows(restart)));
    const right = pages[0]?.cells.filter((c) => c.x === 200) ?? [];
    expect(right[0]?.height).toBeLessThan(30);
    const merged = pages[0]?.cells[0];
    expect(merged?.height).toBeCloseTo(end);
    // Every nested cell is drawn whole, past the first row.
    const nested = pages[0]?.cells.filter((c) => c.lines.length && c.x === 6) ?? [];
    expect(nested).toHaveLength(6);
    expect(nested.every((c) => c.height >= 10 && c.y + c.height <= end + 0.01)).toBe(true);
  });
});
