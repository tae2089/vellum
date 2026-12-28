import { describe, expect, it } from "vitest";
import type { PptxParagraph, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => text.length * 10;
const box = (paragraph: Partial<PptxParagraph>, text: string): PptxTextBox => ({
  x: 0,
  y: 0,
  width: 214.4,
  height: 200,
  insets: { left: 7.2, top: 0, right: 7.2, bottom: 0 },
  paragraphs: [{ text, fontSize: 10, bold: false, color: "#000000", ...paragraph }],
});
const lefts = (paragraph: Partial<PptxParagraph>, text = "aaaa bbbb cccc dddd eeee ffff") =>
  layoutPptxTextBoxLines(box(paragraph, text), measure).map((line) => line.x - 7.2);

describe("PPTX first line indent #2607", () => {
  it("indents only the first line", () => {
    const [first, second] = lefts({ indent: 36 });
    expect(first).toBeCloseTo(36);
    expect(second).toBeCloseTo(0);
  });

  it("adds the indent to the left margin", () => {
    const [first, second] = lefts({ marginLeft: 36, indent: 18 });
    expect(first).toBeCloseTo(54);
    expect(second).toBeCloseTo(36);
  });

  it("wraps the first line in the narrower width", () => {
    const lines = layoutPptxTextBoxLines(box({ indent: 100 }, "aaaa bbbb cccc dddd"), measure);
    expect(lines[0]?.text.trim()).toBe("aaaa bbbb");
    expect(lines[0]?.width).toBeLessThanOrEqual(100);
  });
});
