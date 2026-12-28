import { describe, expect, it } from "vitest";
import { parseBodyPr } from "../../src/adapters/pptx/pptx-text-styles.js";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { textFrame, textRotation } from "../../src/adapters/pptx/pptx-word-art.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const box = (rot: number, text = "aaaa bbbb") =>
  ({
    x: 0,
    y: 0,
    width: 200,
    height: 40,
    rot,
    insets: { left: 0, top: 0, right: 0, bottom: 0 },
    paragraphs: [{ text, fontSize: 10, bold: false, color: "#000000", align: "left" }],
    ...parseBodyPr('<a:bodyPr upright="1"/>'),
  }) as PptxTextBox;

describe("PPTX upright text #2575", () => {
  it("is not turned with the shape", () => {
    expect(textFrame(box(45)).rot).toBe(0);
    expect(textRotation(box(45))).toBe(0);
  });

  it("uses the shape's visual bounds after about a quarter turn", () => {
    expect(layoutPptxTextBoxLines(box(90))[0]?.x).toBeCloseTo(80);
    expect(layoutPptxTextBoxLines(box(30))[0]?.x).toBeCloseTo(0);
  });
});
