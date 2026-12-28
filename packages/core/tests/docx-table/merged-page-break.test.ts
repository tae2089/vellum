import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

describe("DOCX vertically merged cell across pages (#2725)", () => {
  it("draws the merged cell's box on the continued page too", () => {
    const merged = (restart: boolean) =>
      xmlCell("", `<w:vMerge${restart ? ' w:val="restart"' : ""}/><w:shd w:fill="FF0000"/>`);
    const row = (restart: boolean) => `<w:tr>${merged(restart)}${xmlCell("x")}</w:tr>`;
    const { pages } = layoutRows(xmlTable(row(true) + row(false).repeat(9)), 45);
    expect(pages).toHaveLength(3);
    for (const page of pages) {
      const red = page.cells.filter((cell) => cell.shading === "#ff0000");
      expect(red).toHaveLength(1);
      const others = page.cells.filter((cell) => cell.shading !== "#ff0000");
      expect(red[0]?.height).toBe(others.reduce((sum, cell) => sum + cell.height, 0));
    }
  });
});
