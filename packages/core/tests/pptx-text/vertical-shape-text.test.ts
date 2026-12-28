import { describe, expect, it } from "vitest";
import { transformPptxLineRect } from "../../src/adapters/pptx/pptx-text-render.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

/** Where the first line of a 100 x 200 box at (0, 0) ends up on the slide. */
const placed = (shape: Partial<PptxTextBox>) => {
  const box = {
    x: 0,
    y: 0,
    width: 100,
    height: 200,
    insets: { left: 0, top: 0, right: 0, bottom: 0 },
    paragraphs: [{ text: "a", fontSize: 10, bold: false, color: "#000000", align: "left" }],
    ...shape,
  } as PptxTextBox;
  const [line] = layoutPptxTextBoxLines(box);
  if (!line) throw new Error("no line");
  const at = transformPptxLineRect(line.x, line.y, line.width, line.height, box);
  return [at.x, at.y, at.x + at.w, at.y + at.h].map(Math.round);
};

describe("PPTX vertical text in preset shapes #3462", () => {
  it.each(["eaVert", "vert", "mongolianVert", "vert270"])(
    "keeps %s text in the text rectangle of an ellipse",
    (vert) => {
      const [left = 0, top = 0, right = 0, bottom = 0] = placed({ shapeType: "ellipse", vert });
      expect(left).toBeGreaterThanOrEqual(14);
      expect(right).toBeLessThanOrEqual(86);
      expect(top).toBeGreaterThanOrEqual(29);
      expect(bottom).toBeLessThanOrEqual(171);
    },
  );

  it("follows a text rectangle that is off center", () => {
    const [left = 0, top = 0, right = 0] = placed({ shapeType: "triangle", vert: "eaVert" });
    expect([top, right]).toEqual([100, 75]);
    expect(left).toBeGreaterThanOrEqual(25);
  });

  // Ordinary vertical text boxes are rectangles and stay where they were.
  it("leaves a rectangle as it was", () => {
    expect(placed({ shapeType: "rect", vert: "eaVert" })).toEqual(placed({ vert: "eaVert" }));
    expect(placed({ vert: "eaVert" })[2]).toBe(100);
  });
});
