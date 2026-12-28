import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const lines = (count: number) =>
  `<w:tc>${"<w:p><w:r><w:t>x</w:t></w:r></w:p>".repeat(count)}</w:tc>`;

describe("DOCX row continued on the next page (#2736)", () => {
  it("restarts the text at the top of the continued cell", () => {
    // 10pt lines on 105pt pages: nine fit above the 6pt slack, the rest must start at the top.
    const { pages } = layoutRows(xmlTable(`<w:tr>${lines(25)}${xmlCell("a")}</w:tr>`), 105);
    expect(pages.map((page) => page.lines[0]?.y)).toEqual([0, 0, 0]);
    expect(pages.map((page) => page.lines.length)).toEqual([10, 9, 7]);
  });
});
