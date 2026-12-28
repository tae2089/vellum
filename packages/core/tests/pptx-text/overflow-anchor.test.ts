import { describe, expect, it } from "vitest";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const ys = (anchor: "ctr" | "b") => {
  const paragraph = { text: "a", fontSize: 10, bold: false, color: "#000000", align: "left" };
  const box = {
    x: 0,
    y: 100,
    width: 200,
    height: 20,
    anchor,
    insets: { left: 0, top: 0, right: 0, bottom: 0 },
    paragraphs: [paragraph, paragraph, paragraph, paragraph],
  } as PptxTextBox;
  return layoutPptxTextBoxLines(box).map((line) => line.y);
};

describe("PPTX overflowing anchored text #2458", () => {
  it("ends at the bottom and spills upward", () => {
    expect((ys("b").at(-1) ?? 0) + 13.5).toBeCloseTo(120);
    expect(ys("b")[0]).toBeLessThan(100);
  });

  it("spills both ways when centered", () => {
    expect((ys("ctr")[0] ?? 0) + (4 * 13.5) / 2).toBeCloseTo(110);
  });
});
