import { describe, expect, it } from "vitest";
import type { PptxParagraph, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => text.length * 10;
const line = (align: PptxParagraph["align"]) => {
  const box: PptxTextBox = {
    x: 0,
    y: 0,
    width: 314.4,
    height: 40,
    insets: { left: 7.2, top: 0, right: 7.2, bottom: 0 },
    paragraphs: [{ text: "ab\tcd", fontSize: 10, bold: false, color: "#000000", align }],
  };
  const [first] = layoutPptxTextBoxLines(box, measure);
  const last = first?.runs.at(-1);
  return { left: first?.x ?? 0, right: (first?.x ?? 0) + (last?.x ?? 0) + (last?.width ?? 0) };
};

describe("PPTX alignment of a line with a tab #2885", () => {
  it("right aligns the whole line", () => {
    expect(line("right").right).toBeCloseTo(307.2);
  });

  it("centers the whole line", () => {
    const { left, right } = line("center");
    expect((left + right) / 2).toBeCloseTo(157.2);
  });

  it("leaves left and justified lines at the margin", () => {
    expect(line("left").left).toBeCloseTo(7.2);
    expect(line("justify").left).toBeCloseTo(7.2);
  });
});
