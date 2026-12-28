import { describe, expect, it } from "vitest";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const top = (anchor: "t" | "ctr" | "b") => {
  const paragraph = { text: "a", fontSize: 10, bold: false, color: "#000000", align: "left" };
  const box = {
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    numCol: 2,
    anchor,
    insets: { left: 0, top: 0, right: 0, bottom: 0 },
    paragraphs: [paragraph, paragraph, paragraph],
  } as PptxTextBox;
  return layoutPptxTextBoxLines(box)[0]?.y ?? 0;
};

describe("PPTX vertical anchor with columns #2873", () => {
  it("places the tallest column by the anchor", () => {
    expect(top("t")).toBe(0);
    expect(top("ctr")).toBeCloseTo((100 - 3 * 13.5) / 2);
    expect(top("b")).toBeCloseTo(100 - 3 * 13.5);
  });
});
