import { describe, expect, it } from "vitest";
import { searchOffsets } from "../../src/adapters/office-search-widths.js";
import { buildPptxSlideSpans } from "../../src/adapters/pptx/pptx-slide-spans.js";
import type { PptxSlide } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const box = (align: "justify" | "left") => ({
  x: 0,
  y: 0,
  width: 200,
  height: 100,
  paragraphs: [
    {
      text: "aa bb cc dddddddddddddddddd",
      fontSize: 20,
      bold: false,
      color: "#000000",
      align,
    },
  ],
});
const firstSpan = (align: "justify" | "left") => {
  const slide = { textBoxes: [box(align)], tables: [], charts: [] } as unknown as PptxSlide;
  const [span] = buildPptxSlideSpans(slide, 720, 540).spans;
  if (!span) throw new Error("no span");
  return span;
};

describe("PPTX justified line search #3554", () => {
  it("follows the widened spaces up to the right edge", () => {
    const span = firstSpan("justify");
    const [line] = layoutPptxTextBoxLines(box("justify"));
    expect(line?.justifyTargetWidth).toBeDefined();
    expect(span.rect.width * 720).toBeCloseTo(line?.justifyTargetWidth ?? 0, 1);
    const last = searchOffsets(span, span.text.length - 2, span.text.length);
    const plain = searchOffsets(firstSpan("left"), span.text.length - 2, span.text.length);
    expect(last?.[1]).toBeCloseTo(1, 5);
    expect((last?.[0] ?? 0) * span.rect.width).toBeGreaterThan(
      (plain?.[0] ?? 0) * firstSpan("left").rect.width,
    );
  });
});
