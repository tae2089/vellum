import { expect, test, vi } from "vitest";
import { layoutParagraphIntoLines } from "../../src/adapters/docx/docx-layout-extras.js";
import { DEFAULT_RUN_STYLE, type DocxParagraph } from "../../src/adapters/docx/docx-types.js";

const body = (
  fontFamily: string,
  measureLineFont: boolean,
  lineSpacing?: DocxParagraph["lineSpacing"],
): DocxParagraph => ({
  kind: "paragraph",
  align: "left",
  indentLeft: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  lineSpacing,
  runs: [
    { text: "ABC", style: { ...DEFAULT_RUN_STYLE, fontFamily, fontSize: 20, measureLineFont } },
  ],
});

test("#3405 uses available named-font measurements and leaves default and exact lines alone", () => {
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return {
          font: "",
          measureText(this: { font: string }, _text: string) {
            return this.font.includes("Measured")
              ? { width: 250, fontBoundingBoxAscent: 80, fontBoundingBoxDescent: 30 }
              : { width: 235, fontBoundingBoxAscent: 72, fontBoundingBoxDescent: 21 };
          },
        };
      }
    },
  );
  try {
    const explicit = layoutParagraphIntoLines(body("Measured", true), 0, 0, 400);
    const missing = layoutParagraphIntoLines(body("Missing", true), 0, 0, 400);
    const normal = layoutParagraphIntoLines(body("sans-serif", false), 0, 0, 400);
    const exact = layoutParagraphIntoLines(
      body("Measured", true, { rule: "exact", line: 300 }),
      0,
      0,
      400,
    );
    expect(explicit.totalHeight).toBeCloseTo(22);
    expect(explicit.lines[0]?.baseline).toBeCloseTo(16);
    expect(missing.totalHeight).toBeCloseTo(29);
    expect(normal.totalHeight).toBeCloseTo(29);
    expect(exact.totalHeight).toBeCloseTo(15);
  } finally {
    vi.unstubAllGlobals();
  }
});
