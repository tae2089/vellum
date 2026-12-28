import { describe, expect, it } from "vitest";
import type { PptxParagraph, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => text.length * 10;
const layout = (paragraph: Partial<PptxParagraph>, text: string) => {
  const box: PptxTextBox = {
    x: 0,
    y: 0,
    width: 214.4,
    height: 200,
    insets: { left: 7.2, top: 0, right: 7.2, bottom: 0 },
    paragraphs: [{ text, fontSize: 10, bold: false, color: "#000000", ...paragraph }],
  };
  return layoutPptxTextBoxLines(box, measure);
};

describe("PPTX hanging indent without a bullet #2457", () => {
  it("starts the first line left of the others", () => {
    const [first, second] = layout(
      { marginLeft: 36, indent: -36 },
      "aaaa bbbb cccc dddd eeee ffff",
    );
    expect(first?.x).toBeCloseTo(7.2);
    expect(second?.x).toBeCloseTo(43.2);
  });

  it("never starts left of the text box inset", () => {
    expect(layout({ marginLeft: 10, indent: -36 }, "aaaa")[0]?.x).toBeCloseTo(7.2);
  });

  it("stops the first tab of a hanging line at the left margin", () => {
    const [line] = layout({ marginLeft: 50, indent: -50 }, "a\tbbbb");
    expect((line?.x ?? 0) + (line?.runs.at(-1)?.x ?? 0)).toBeCloseTo(57.2);
  });
});
