import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const lines = (count: number, tcPr = "") =>
  `<w:tc><w:tcPr>${tcPr}</w:tcPr>${"<w:p><w:r><w:t>a</w:t></w:r></w:p>".repeat(count)}</w:tc>`;
const exact = (twips: number) => `<w:trPr><w:trHeight w:val="${twips}" w:hRule="exact"/></w:trPr>`;

describe("DOCX exact row height (#2846)", () => {
  it("shows only the lines that fit", () => {
    const { pages } = layoutRows(xmlTable(`<w:tr>${exact(500)}${lines(6)}</w:tr>`));
    expect(pages[0]?.lines.map((line) => line.y)).toEqual([0, 10]);
  });

  it("lets a merged cell use all of its rows", () => {
    const rows =
      `<w:tr>${exact(300)}${lines(6, '<w:vMerge w:val="restart"/>')}</w:tr>` +
      `<w:tr>${exact(300)}${xmlCell("", "<w:vMerge/>")}</w:tr>`;
    expect(layoutRows(xmlTable(rows)).pages[0]?.lines).toHaveLength(3);
  });

  it("keeps every line of a row that may grow", () => {
    expect(layoutRows(xmlTable(`<w:tr>${lines(6)}</w:tr>`)).pages[0]?.lines).toHaveLength(6);
  });
});
