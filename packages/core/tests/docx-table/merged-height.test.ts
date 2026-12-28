import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const tall = (lines: number, merge: string) =>
  `<w:tc><w:tcPr>${merge}</w:tcPr>${"<w:p><w:r><w:t>a</w:t></w:r></w:p>".repeat(lines)}</w:tc>`;
const restart = '<w:vMerge w:val="restart"/>';
const next = xmlCell("", "<w:vMerge/>");
const rowTops = (rows: string) => {
  const { pages, end } = layoutRows(xmlTable(rows));
  return [...new Set(pages[0]?.cells.map((cell) => cell.y)), end];
};

describe("DOCX text of a vertically merged cell (#2853)", () => {
  it("uses the whole merged height and grows only the last row", () => {
    const rows = `<w:tr>${tall(8, restart)}${xmlCell("b")}</w:tr><w:tr>${next}${xmlCell("c")}</w:tr>`;
    expect(rowTops(rows)).toEqual([0, 10, 80]);
  });

  it("leaves rows alone when they already hold the text", () => {
    const rows = `<w:tr>${tall(2, restart)}${xmlCell("b")}</w:tr><w:tr>${next}${xmlCell("c")}</w:tr>`;
    expect(rowTops(rows)).toEqual([0, 10, 20]);
  });

  it("keeps a merged block together on one page", () => {
    const rows =
      `<w:tr>${xmlCell("x")}${xmlCell("y")}</w:tr>`.repeat(3) +
      `<w:tr>${tall(8, restart)}${xmlCell("b")}</w:tr><w:tr>${next}${xmlCell("c")}</w:tr>`;
    const { pages } = layoutRows(xmlTable(rows), 100);
    expect(pages).toHaveLength(2);
    expect(pages[1]?.lines).toHaveLength(10);
  });
});
