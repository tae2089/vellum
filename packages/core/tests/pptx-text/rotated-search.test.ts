import { describe, expect, it } from "vitest";
import { searchRects } from "../../src/adapters/office-search-widths.js";
import { buildPptxSlideSpans } from "../../src/adapters/pptx/pptx-slide-spans.js";
import type { PptxSlide } from "../../src/adapters/pptx/pptx-types.js";

const spanOf = (rot: number) => {
  const paragraph = { text: "alpha beta gamma", fontSize: 20, bold: false, color: "#000000" };
  const slide = {
    textBoxes: [{ x: 100, y: 100, width: 300, height: 100, rot, paragraphs: [paragraph] }],
    tables: [],
  } as unknown as PptxSlide;
  const [span] = buildPptxSlideSpans(slide, 720, 405).spans;
  if (!span) throw new Error("no span");
  return span;
};

describe("PPTX search inside a turned line #2585", () => {
  it("follows the slope instead of covering the line's bounding box", () => {
    const span = spanOf(30);
    const rects = searchRects(span, 11, 16);
    expect(rects).toHaveLength(5);
    for (const rect of rects) expect(rect.height).toBeLessThan(span.rect.height / 2);
    const tops = rects.map((rect) => rect.top);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    expect(tops.at(-1)).toBeGreaterThan(tops[0] ?? 0);
  });

  it("mirrors the order in a half-turned line", () => {
    const [first, second] = searchRects(spanOf(180), 0, 2);
    expect(second?.left).toBeLessThan(first?.left ?? 0);
  });

  it("leaves upright lines to the plain offsets", () => {
    expect(searchRects(spanOf(0), 0, 2)).toEqual([]);
  });
});
