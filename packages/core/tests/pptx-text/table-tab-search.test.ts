import { describe, expect, it, vi } from "vitest";
import { searchOffsets } from "../../src/adapters/office-search-widths.js";
import { buildPptxSlideSpans } from "../../src/adapters/pptx/pptx-slide-spans.js";
import type { PptxSlide } from "../../src/adapters/pptx/pptx-types.js";

vi.mock("../../src/adapters/pptx/pptx-shape/table-tab-offsets.js", () => ({
  tableTabSearchOffsets: (_line: unknown, text: string) =>
    Array.from({ length: text.length + 1 }, (_, i) => (i === 0 ? 0 : 0.75 + i / 100)),
}));

describe("PPTX search in a table cell line with a tab #2870", () => {
  it("takes the offsets of the tabbed layout", () => {
    const paragraph = { text: "a\tb", fontSize: 10, bold: false, color: "#000000", align: "left" };
    const slide = {
      textBoxes: [],
      tables: [
        {
          x: 0,
          y: 0,
          width: 300,
          height: 40,
          colWidths: [300],
          rowHeights: [40],
          rows: [["a\tb"]],
          cells: [[{ text: "a\tb", paragraphs: [paragraph] }]],
        },
      ],
    } as unknown as PptxSlide;
    const [span] = buildPptxSlideSpans(slide, 720, 405).spans;
    if (!span) throw new Error("no span");
    expect(searchOffsets(span, 1, 3)[0]).toBeCloseTo(0.76);
  });
});
