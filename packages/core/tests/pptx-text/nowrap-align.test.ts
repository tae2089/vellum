import { describe, expect, it } from "vitest";
import type { PptxParagraph, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => text.length * 10;
const line = (align: PptxParagraph["align"], text: string) => {
  const box: PptxTextBox = {
    x: 100,
    y: 0,
    width: 114.4,
    height: 40,
    noWrap: true,
    insets: { left: 7.2, top: 0, right: 7.2, bottom: 0 },
    paragraphs: [{ text, fontSize: 10, bold: false, color: "#000000", align }],
  };
  const [first] = layoutPptxTextBoxLines(box, measure);
  return { left: first?.x ?? 0, right: (first?.x ?? 0) + (first?.width ?? 0) };
};

describe("PPTX alignment with wrapping off #2739", () => {
  const long = "x".repeat(20);

  it("overflows both sides when centered", () => {
    const { left, right } = line("center", long);
    expect((left + right) / 2).toBeCloseTo(157.2);
  });

  it("overflows to the left when right aligned", () => {
    expect(line("right", long).right).toBeCloseTo(207.2);
  });

  it("aligns short text and keeps left text at the inset", () => {
    expect(line("right", "ab").right).toBeCloseTo(207.2);
    expect(line("left", long).left).toBeCloseTo(107.2);
  });
});
