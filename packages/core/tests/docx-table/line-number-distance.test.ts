import { describe, expect, it } from "vitest";
import { parseSectPr } from "../../src/adapters/docx/docx-xml.js";

const numbering = (attrs: string) =>
  parseSectPr(`<w:sectPr><w:lnNumType ${attrs}/></w:sectPr>`).lineNumbering;

describe("DOCX line number distance with units (#2991)", () => {
  it("keeps fractional twips from a unit measure", () => {
    expect(numbering('w:distance="1cm"')?.distance).toBeCloseTo(72 / 2.54);
    expect(numbering('w:distance="360"')?.distance).toBe(18);
  });

  it("falls back for negative distances and fractional counters", () => {
    expect(numbering('w:distance="-1cm"')?.distance).toBe(9);
    expect(numbering('w:start="1cm" w:countBy="1cm"')).toMatchObject({ start: 1, countBy: 1 });
  });
});
