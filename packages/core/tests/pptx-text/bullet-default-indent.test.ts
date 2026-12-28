import { describe, expect, it } from "vitest";
import type { PptxParagraph, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => text.length * 10;
const line = (paragraph: Partial<PptxParagraph>) => {
  const box: PptxTextBox = {
    x: 0,
    y: 0,
    width: 214.4,
    height: 100,
    insets: { left: 7.2, top: 0, right: 7.2, bottom: 0 },
    paragraphs: [
      { text: "a", fontSize: 10, bold: false, color: "#000000", listMarker: "•", ...paragraph },
    ],
  };
  const [first] = layoutPptxTextBoxLines(box, measure);
  return [(first?.markerX ?? 0) - 7.2, (first?.x ?? 0) - 7.2].map((x) => Math.round(x * 10) / 10);
};

describe("PPTX bulleted paragraph without indent #3453", () => {
  it("puts the marker at marL and the text after it", () => {
    expect(line({ marginLeft: 36 })).toEqual([36, 56]);
  });

  // The usual bullets keep their places: no margin, and a hanging indent.
  it("leaves common bullets where they were", () => {
    expect(line({})).toEqual([0, 20]);
    expect(line({ marginLeft: 36, indent: -36 })).toEqual([0, 36]);
  });
});
