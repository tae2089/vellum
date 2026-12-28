import { describe, expect, it } from "vitest";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";
import { fontAlignShift } from "../../src/adapters/pptx/pptx-text-render.js";

describe("PPTX fontAlgn #2559", () => {
  it("is read from the paragraph or its list level", () => {
    const parse = (pPr: string, level = {}) =>
      parsePptxParagraph(
        `<a:p>${pPr}<a:r><a:t>a</a:t></a:r></a:p>`,
        new Map(),
        1,
        new Map(),
        () => level,
      );
    expect(parse('<a:pPr fontAlgn="t"/>')).toMatchObject({ fontAlign: "t" });
    expect(parse("", { fontAlign: "ctr" })).toMatchObject({ fontAlign: "ctr" });
  });

  it("moves smaller text up to the top or middle of the line, or down to the bottom", () => {
    expect(fontAlignShift("t", 28, 10)).toBeLessThan(fontAlignShift("ctr", 28, 10));
    expect(fontAlignShift("ctr", 28, 10)).toBeLessThan(0);
    expect(fontAlignShift("b", 28, 10)).toBeGreaterThan(0);
    for (const align of ["base", "auto", undefined]) expect(fontAlignShift(align, 28, 10)).toBe(0);
  });
});
