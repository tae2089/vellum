import { describe, expect, it } from "vitest";
import type { PptxTextBox } from "../../src/adapters/pptx/pptx-types.js";
import { layoutPptxTextBoxLines } from "../../src/adapters/pptx/pptx-wrap.js";

const measure = (text: string) => [...text].length * 10;
const lines = (text: string) => {
  const box: PptxTextBox = {
    x: 0,
    y: 0,
    width: 114.4,
    height: 900,
    insets: { left: 7.2, top: 0, right: 7.2, bottom: 0 },
    paragraphs: [{ text, fontSize: 10, bold: false, color: "#000000" }],
  };
  return layoutPptxTextBoxLines(box, measure).map((line) => line.text);
};

describe("PPTX wrapping keeps grapheme clusters whole #2888", () => {
  it.each([
    ["emoji", "👨‍👩‍👧‍👦👩🏽‍💻🇰🇷❤️1️⃣".repeat(4)],
    ["decomposed Hangul", "한글".normalize("NFD").repeat(8)],
    ["combining marks", "é ä ñ ô".normalize("NFD").replaceAll(" ", "").repeat(8)],
  ])("never splits %s", (_name, text) => {
    const clusters = new Set([...new Intl.Segmenter().segment(text)].map((part) => part.segment));
    const wrapped = lines(text);
    expect(wrapped.length).toBeGreaterThan(1);
    for (const line of wrapped) {
      for (const part of new Intl.Segmenter().segment(line)) {
        expect(clusters.has(part.segment)).toBe(true);
      }
    }
    expect(wrapped.join("")).toBe(text);
  });
});
