import { describe, expect, it } from "vitest";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const ys = (vert: string) => {
  const paragraph = { text: "a", fontSize: 10, bold: false, color: "#000000", align: "left" };
  const box = {
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    vert,
    paragraphs: [paragraph, paragraph],
  } as PptxTextBox;
  return layoutPptxTextBoxLines(box).map((line) => line.y);
};

describe("PPTX mongolianVert line order #2822", () => {
  it("stacks lines the other way round from vert", () => {
    const [first, second] = ys("mongolianVert");
    expect(first).toBeGreaterThan(second ?? 0);
    expect(ys("vert")[0]).toBeLessThan(ys("vert")[1] ?? 0);
  });
});
