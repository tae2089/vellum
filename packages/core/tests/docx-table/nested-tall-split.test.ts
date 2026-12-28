import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const paragraphs = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `<w:p><w:r><w:t>${prefix}${i}</w:t></w:r></w:p>`).join(
    "",
  );
const fill = '<w:shd w:fill="00FF00"/>';
const box = (body: string) => `<w:tc><w:tcPr>${fill}</w:tcPr>${body}<w:p/></w:tc>`;
const outer = (inner: string) => xmlTable(`<w:tr><w:tc>${inner}<w:p/></w:tc></w:tr>`, [4000]);

/** Every 10pt line once, inside its page, and every filled box inside it too. */
function check(xml: string, pageHeight: number) {
  const { pages } = layoutRows(xml, pageHeight);
  for (const page of pages) {
    for (const item of [...page.lines, ...page.cells]) {
      expect(item.y).toBeGreaterThanOrEqual(0);
      expect(item.y + item.height).toBeLessThanOrEqual(pageHeight + 0.01);
    }
    const boxes = page.cells.filter((cell) => cell.shading === "#00ff00");
    for (const cell of boxes) expect(cell.height).toBeGreaterThan(0);
    // The filled column shows on every page that has some of its text.
    if (page.lines.length > 2) expect(boxes.length).toBeGreaterThan(0);
  }
  const lines = pages.flatMap((page) => page.cells.flatMap((cell) => cell.lines));
  return { pages, lines };
}

describe("DOCX nested cells taller than a page (#2926)", () => {
  it("continues one tall nested cell over several pages", () => {
    const inner = xmlTable(`<w:tr>${box(paragraphs("n", 40))}</w:tr>`, [2000]);
    const { pages, lines } = check(outer(inner), 105);
    expect(pages.length).toBeLessThanOrEqual(6);
    expect(new Set(lines).size).toBe(lines.length);
    // 40 nested lines, the closing paragraph of the nested cell and of the outer one.
    expect(lines).toHaveLength(42);
    const filled = pages.map((page) => page.cells.find((cell) => cell.shading)?.height ?? 0);
    expect(filled[1]).toBeGreaterThan(90);
  });

  it("continues through two levels of nesting", () => {
    const deepest = xmlTable(`<w:tr>${box(paragraphs("d", 30))}</w:tr>`, [1000]);
    const middle = xmlTable(`<w:tr><w:tc>${deepest}<w:p/></w:tc></w:tr>`, [2000]);
    const { pages, lines } = check(outer(middle), 105);
    expect(pages.length).toBeLessThanOrEqual(5);
    expect(lines).toHaveLength(33);
  });

  it("starts a later tall row after a shorter one, and keeps fitting rows whole", () => {
    const rows =
      Array.from({ length: 7 }, (_, i) => `<w:tr>${xmlCell(`r${i}`, fill)}</w:tr>`).join("") +
      `<w:tr>${box(paragraphs("t", 25))}</w:tr><w:tr>${xmlCell("end", fill)}</w:tr>`;
    const { pages, lines } = check(outer(xmlTable(rows, [2000])), 105);
    expect(pages.length).toBeLessThanOrEqual(5);
    expect(lines).toHaveLength(7 + 26 + 1 + 1);
    const nested = pages.flatMap((page) => page.cells.filter((cell) => cell.shading));
    for (const cell of nested) expect(cell.lines.length).toBeGreaterThan(0);
  });
});
