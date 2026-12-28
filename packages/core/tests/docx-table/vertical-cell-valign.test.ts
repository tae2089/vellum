import { describe, expect, it } from "vitest";
import { layoutRows, xmlTable } from "./layout-rows.js";

const cell = (props: string) =>
  `<w:tc><w:tcPr>${props}</w:tcPr><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc>`;
const shift = (vAlign: string, direction = "btLr") => {
  const align = vAlign ? `<w:vAlign w:val="${vAlign}"/>` : "";
  const { pages } = layoutRows(
    xmlTable(`<w:tr>${cell(`<w:textDirection w:val="${direction}"/>${align}`)}</w:tr>`, [2000]),
  );
  return (pages[0]?.cells[0] as { acrossShift?: number } | undefined)?.acrossShift;
};

describe("DOCX vertical cell alignment (#3438)", () => {
  it("shifts the one column across the cell", () => {
    // A 100pt cell, 6pt pads and a 10pt column leave 78pt.
    expect(shift("bottom")).toBe(78);
    expect(shift("center")).toBe(39);
    expect(shift("bottom", "tbRl")).toBe(78);
  });

  it("leaves top aligned and unaligned cells alone", () => {
    expect(shift("")).toBeUndefined();
    expect(shift("top")).toBeUndefined();
  });
});
