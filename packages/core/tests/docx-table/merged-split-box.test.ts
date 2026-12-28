import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const lines = (count: number, tcPr: string) =>
  `<w:tc><w:tcPr>${tcPr}</w:tcPr>${"<w:p><w:r><w:t>x</w:t></w:r></w:p>".repeat(count)}</w:tc>`;
const fill = '<w:shd w:fill="FFFF00"/>';
const restart = `<w:vMerge w:val="restart"/>${fill}`;
const more = `<w:tr>${xmlCell("", "<w:vMerge/>")}${xmlCell("b")}</w:tr>`;

/** Height covered by first-column boxes on each page. */
const covered = (pages: ReturnType<typeof layoutRows>["pages"]) =>
  pages.map((page) => page.cells.filter((c) => c.x === 0).reduce((sum, c) => sum + c.height, 0));

describe("DOCX vertical merge taller than a page (#3432)", () => {
  it("keeps its box down to the last merged row", () => {
    // 30 lines on 105pt pages, then five more rows of the merge.
    const rows = `<w:tr>${lines(30, restart)}${xmlCell("a")}</w:tr>${more.repeat(5)}`;
    const { pages, end } = layoutRows(xmlTable(rows), 105);
    const all = pages.flatMap((page) => page.cells.filter((c) => c.x === 0));
    expect(all.every((c) => c.shading === "#ffff00")).toBe(true);
    const last = pages
      .at(-1)
      ?.cells.filter((c) => c.x === 0)
      .at(-1);
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBeCloseTo(end);
    expect(covered(pages).every((height) => height > 0)).toBe(true);
  });

  it("keeps the box of a merge running through a row split over pages", () => {
    const rows = `<w:tr>${xmlCell("a", restart)}${xmlCell("a")}</w:tr><w:tr>${xmlCell("", "<w:vMerge/>")}${lines(30, "")}</w:tr>`;
    const { pages } = layoutRows(xmlTable(rows), 105);
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages) expect(page.cells.some((c) => c.shading === "#ffff00")).toBe(true);
  });
});
