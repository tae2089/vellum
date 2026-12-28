import { describe, expect, it } from "vitest";
import { searchRects } from "../../src/adapters/office-search-widths.js";
import { buildPptxSlideSpans } from "../../src/adapters/pptx/pptx-slide-spans.js";
import type { PptxSlide, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";

const areas = (turn: Partial<PptxTextBox>) => {
  const box: PptxTextBox = {
    x: 100,
    y: 100,
    width: 240,
    height: 100,
    paragraphs: [{ text: "alpha\tbeta", fontSize: 20, bold: false, color: "#000000" }],
    ...turn,
  };
  const slide = { textBoxes: [box], tables: [], charts: [] } as unknown as PptxSlide;
  const [span] = buildPptxSlideSpans(slide, 720, 540).spans;
  return span ? searchRects(span, 6, 10) : [];
};

describe("PPTX tabbed line search in a turned box #3460", () => {
  it("covers only the characters after the tab", () => {
    const turned = areas({ rot: 45 });
    expect(turned).toHaveLength(4);
    for (const rect of turned) expect(rect.height * 540).toBeLessThan(40);
    expect(areas({ vert: "vert", height: 240 })).toHaveLength(4);
  });

  it("leaves a level tabbed line as it was", () => {
    expect(areas({})).toEqual([]);
  });
});
