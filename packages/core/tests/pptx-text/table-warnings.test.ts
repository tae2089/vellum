import { describe, expect, it } from "vitest";
import { emitPptxTextWarnings } from "../../src/adapters/pptx/pptx-text-render.js";
import type { PptxSlide } from "../../src/adapters/pptx/pptx-types.js";

describe("PPTX table cell list warnings #2814", () => {
  it("forwards the warnings of cell paragraphs", () => {
    const warnings: string[] = [];
    const slide = {
      textBoxes: [],
      tables: [{ rows: [], cells: [[{ text: "x", paragraphs: [{ warning: "cell warning" }] }]] }],
    } as unknown as PptxSlide;
    emitPptxTextWarnings(slide, (warning) => warnings.push(warning));
    expect(warnings).toEqual(["cell warning"]);
  });
});
