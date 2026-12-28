import { describe, expect, it } from "vitest";
import { parseSectPr } from "../../src/adapters/docx/docx-xml.js";

const cols = (attrs: string, body = "") =>
  parseSectPr(`<w:sectPr><w:cols ${attrs}>${body}</w:cols></w:sectPr>`);
const two = '<w:col w:w="2000" w:space="720"/><w:col w:w="1in"/>';

describe("DOCX section column properties (#2900)", () => {
  it("reads unequal columns in points and counts them", () => {
    const setup = cols('w:num="1" w:equalWidth="0" w:sep="on"', two);
    expect(setup.columns).toEqual([
      { width: 100, space: 36 },
      { width: 72, space: 0 },
    ]);
    expect([setup.columnCount, setup.columnSeparator]).toEqual([2, true]);
  });

  it("ignores w:col for equal widths and a disabled separator", () => {
    const setup = cols('w:num="3" w:sep="off"', two);
    expect(setup.columns).toBeUndefined();
    expect(setup.columnSeparator).toBeUndefined();
    expect(setup.columnCount).toBe(3);
  });
});
