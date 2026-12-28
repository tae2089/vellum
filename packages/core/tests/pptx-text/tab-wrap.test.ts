import { describe, expect, it } from "vitest";
import type { PptxParagraph, PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => text.length * 10;
const layout = (text: string, paragraph: Partial<PptxParagraph> = {}) => {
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
const widest = (lines: ReturnType<typeof layout>) =>
  Math.max(...lines.flatMap((line) => line.runs.map((run) => line.x + run.x + run.width)));

describe("PPTX wrapping of lines with tabs #2884", () => {
  it("counts the space a tab really takes", () => {
    const lines = layout("aa\tbb\tcc\tdd\tee");
    expect(lines.length).toBeGreaterThan(1);
    expect(widest(lines)).toBeLessThanOrEqual(207.2);
    expect(lines.map((line) => line.text).join("")).toContain("ee");
  });

  it("breaks a long word that follows a tab", () => {
    const lines = layout(`a\t${"b".repeat(30)}`);
    expect(widest(lines)).toBeLessThanOrEqual(207.2);
  });

  it("keeps text at a right tab on the right edge on one line", () => {
    const lines = layout("name\t12", { tabStops: [{ posPt: 200, align: "r" }] });
    expect(lines).toHaveLength(1);
  });

  it("lets an authored right tab reach past the text area", () => {
    const lines = layout("name\t12", { tabStops: [{ posPt: 207, align: "r" }] });
    expect(lines).toHaveLength(1);
  });
});
