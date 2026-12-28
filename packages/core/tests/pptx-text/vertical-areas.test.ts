import { describe, expect, it } from "vitest";
import { searchRects } from "../../src/adapters/office-search-widths.js";
import { buildPptxSlideSpans } from "../../src/adapters/pptx/pptx-slide-spans.js";
import { transformPptxLineRect } from "../../src/adapters/pptx/pptx-text-render.js";
import type { PptxSlide, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";

const box = (vert: string) =>
  ({
    x: 100,
    y: 100,
    width: 60,
    height: 200,
    vert,
    paragraphs: [{ text: "abcd efgh", fontSize: 20, bold: false, color: "#000000" }],
  }) as unknown as PptxTextBox;
const spanOf = (vert: string) => {
  const slide = { textBoxes: [box(vert)], tables: [] } as unknown as PptxSlide;
  const [span] = buildPptxSlideSpans(slide, 720, 405).spans;
  if (!span) throw new Error("no span");
  return span as typeof span & { angle?: number };
};

describe("PPTX areas of vertical text #2583", () => {
  it.each([
    ["eaVert", 90, 1],
    ["vert", 90, 1],
    ["mongolianVert", 90, 1],
    ["vert270", 270, -1],
  ])("turns %s areas the way the text is drawn", (vert, angle, direction) => {
    const span = spanOf(vert);
    expect(span.angle).toBe(angle);
    expect(span.rect.height * 405).toBeGreaterThan(span.rect.width * 720);
    const [first, second] = searchRects(span, 0, 2);
    expect(Math.sign((second?.top ?? 0) - (first?.top ?? 0))).toBe(direction);
  });

  it("keeps areas inside the box", () => {
    const rect = transformPptxLineRect(30, 190, 100, 20, box("vert"));
    expect(rect.w).toBeCloseTo(20);
    expect(rect.h).toBeCloseTo(100);
  });

  it("leaves horizontal text without an angle", () => {
    expect(spanOf("horz").angle).toBeUndefined();
  });
});
