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

describe("PPTX search in clipped vertical text #3747", () => {
  const bottoms = (turn: Partial<PptxTextBox>) => {
    const box: PptxTextBox = {
      x: 100,
      y: 100,
      width: 200,
      height: 40,
      paragraphs: [{ text: "abcdefghij", fontSize: 20, bold: false, color: "#000000" }],
      noWrap: true,
      ...turn,
    };
    const slide = { textBoxes: [box], tables: [], charts: [] } as unknown as PptxSlide;
    return buildPptxSlideSpans(slide, 720, 540).spans.map((s) => [
      s.rect.top * 540,
      (s.rect.top + s.rect.height) * 540,
    ]);
  };

  it("cuts a turned line at the box's top and bottom", () => {
    for (const turn of [
      { vert: "vert", bodyText: { clip: true } },
      { bodyText: { clip: true, rotation: 90 } },
    ]) {
      const [[top = 0, bottom = 999] = []] = bottoms(turn);
      expect(top).toBeGreaterThanOrEqual(99.99);
      expect(bottom).toBeLessThanOrEqual(140.01);
    }
  });

  it("leaves turned text that is not clipped", () => {
    expect(bottoms({ vert: "vert" })[0]?.[1]).toBeGreaterThan(150);
  });
});

describe("hidden hit of clipped vertical text #3747", () => {
  it("has an area of no height, not a slice of the visible line", async () => {
    const { searchRects } = await import("../../src/adapters/office-search-widths.js");
    const box: PptxTextBox = {
      x: 100,
      y: 100,
      width: 200,
      height: 40,
      paragraphs: [{ text: "abcdefghij", fontSize: 20, bold: false, color: "#000000" }],
      noWrap: true,
      vert: "vert",
      bodyText: { clip: true },
    };
    const slide = { textBoxes: [box], tables: [], charts: [] } as unknown as PptxSlide;
    const [span] = buildPptxSlideSpans(slide, 720, 540).spans;
    const areas = span ? searchRects(span, 8, 10) : [];
    expect(areas).toHaveLength(2);
    for (const area of areas) expect(area.height).toBeCloseTo(0, 6);
  });
});
