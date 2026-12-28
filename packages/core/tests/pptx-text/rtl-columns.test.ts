import { describe, expect, it } from "vitest";
import { parseBodyPr } from "../../src/adapters/pptx/pptx-text-styles.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

describe("PPTX right-to-left columns #2558", () => {
  it("fills the rightmost column first", () => {
    const paragraph = { text: "a", fontSize: 10, bold: false, color: "#000000", align: "left" };
    const box = {
      x: 0,
      y: 0,
      width: 212,
      height: 14,
      insets: { left: 0, top: 0, right: 0, bottom: 0 },
      paragraphs: [paragraph, paragraph],
      ...parseBodyPr('<a:bodyPr numCol="2" rtlCol="1"/>'),
    } as PptxTextBox;
    const [first, second] = layoutPptxTextBoxLines(box);
    expect(first?.x).toBeCloseTo(112);
    expect(second?.x).toBeCloseTo(0);
  });
});
