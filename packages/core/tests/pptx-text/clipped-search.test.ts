import { describe, expect, it } from "vitest";
import { buildPptxSlideSpans } from "../../src/adapters/pptx/pptx-slide-spans.js";
import type { PptxSlide, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";

const spans = (clip: boolean) => {
  const box: PptxTextBox = {
    x: 0,
    y: 100,
    width: 200,
    height: 30,
    paragraphs: ["one", "two", "three"].map((text) => ({
      text,
      fontSize: 20,
      bold: false,
      color: "#000000",
    })),
    ...(clip ? { bodyText: { clip: true } } : {}),
  };
  const slide = { textBoxes: [box], tables: [], charts: [] } as unknown as PptxSlide;
  return buildPptxSlideSpans(slide, 720, 540).spans.map((span) => [
    span.rect.top * 540,
    (span.rect.top + span.rect.height) * 540,
  ]);
};

describe("PPTX search in clipped text #3461", () => {
  it("keeps hidden lines findable with no area outside the box", () => {
    const clipped = spans(true);
    expect(clipped).toHaveLength(3);
    for (const [, bottom = 0] of clipped) expect(bottom).toBeLessThanOrEqual(130.001);
    expect((clipped[2]?.[1] ?? 1) - (clipped[2]?.[0] ?? 0)).toBeCloseTo(0, 5);
  });

  it("leaves overflowing text that is shown as it was", () => {
    expect(spans(false)[2]?.[1]).toBeGreaterThan(150);
  });
});
