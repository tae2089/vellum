import { describe, expect, it } from "vitest";
import { parseSectPr } from "../../src/adapters/docx/docx-xml.js";

describe("DOCX gutter margin (#2476)", () => {
  it("adds the gutter to the left margin", () => {
    const setup = parseSectPr(
      '<w:sectPr><w:pgMar w:left="1440" w:right="1440" w:gutter="1440"/></w:sectPr>',
    );
    expect([setup.marginLeft, setup.marginRight]).toEqual([144, 72]);
    expect(
      parseSectPr('<w:sectPr><w:pgMar w:left="1440" w:gutter="0"/></w:sectPr>').marginLeft,
    ).toBe(72);
  });
});
