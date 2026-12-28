import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const inner = xmlTable(
  Array.from({ length: 25 }, (_, i) => `<w:tr>${xmlCell(`row${i}`)}</w:tr>`).join(""),
  [1000],
);

describe("DOCX nested table across pages (#2926)", () => {
  const { pages } = layoutRows(xmlTable(`<w:tr><w:tc>${inner}<w:p/></w:tc></w:tr>`), 105);

  it("keeps each nested row's box and text together", () => {
    expect(pages.length).toBe(3);
    for (const page of pages) {
      const nested = page.cells.filter((cell) => cell.width < 100);
      for (const cell of nested) {
        expect(cell.lines).toHaveLength(1);
        expect(cell.y).toBeGreaterThanOrEqual(0);
        expect(cell.y + cell.height).toBeLessThanOrEqual(105);
        expect(cell.lines[0]?.y).toBeGreaterThanOrEqual(cell.y);
      }
    }
  });

  it("shows every row once", () => {
    const counts = pages.map((page) => page.cells.filter((cell) => cell.width < 100).length);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(25);
  });
});
