import { describe, expect, it } from "vitest";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const at = (shape: Partial<PptxTextBox>) => {
  const box = {
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    insets: { left: 0, top: 0, right: 0, bottom: 0 },
    paragraphs: [{ text: "a", fontSize: 10, bold: false, color: "#000000", align: "left" }],
    ...shape,
  } as PptxTextBox;
  const [line] = layoutPptxTextBoxLines(box);
  return [Math.round(line?.x ?? -1), Math.round(line?.y ?? -1)];
};

describe("PPTX text rectangle of preset shapes #2740", () => {
  it("places text inside the outline", () => {
    expect(at({ shapeType: "rect" })).toEqual([0, 0]);
    expect(at({ shapeType: "ellipse" })).toEqual([29, 18]);
    expect(at({ shapeType: "diamond" })).toEqual([50, 30]);
    expect(at({ shapeType: "triangle" })).toEqual([50, 60]);
    expect(at({ shapeType: "rightArrow" })).toEqual([0, 30]);
  });

  it("mirrors the rectangle with the outline", () => {
    expect(at({ shapeType: "rtTriangle" })).toEqual([17, 70]);
    expect(at({ shapeType: "rtTriangle", flipH: true })).toEqual([83, 70]);
  });
});
