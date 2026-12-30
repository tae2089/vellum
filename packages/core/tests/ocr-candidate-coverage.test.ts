import { describe, expect, it } from "vitest";
import { mergeOcrWithPageText } from "../src/ocr.js";
import type { NormalizedRect, PageTextContent } from "../src/types.js";

function nativePage(text: string, width: number): PageTextContent {
  return {
    pageIndex: 0,
    pageWidth: 800,
    pageHeight: 600,
    fullText: text,
    spans: [
      {
        text,
        charStart: 0,
        charEnd: text.length,
        fontSize: 18,
        rect: { left: 0, top: 0, width, height: 0.1 },
      },
    ],
  };
}

function word(text: string, width: number, left = 0): { text: string; rect: NormalizedRect } {
  return { text, rect: { left, top: 0, width, height: 0.1 } };
}

describe("OCR candidate coverage", () => {
  it("retains a wider candidate that contains new text beyond an existing letter", () => {
    const page = nativePage("A", 0.02);
    const outcome = mergeOcrWithPageText(page, { pageIndex: 0, words: [word("A B C D", 0.8)] });
    expect(outcome.spans.map((span) => span.text)).toEqual(["A", "A B C D"]);
    expect(outcome.fullText).toBe("A A B C D");
  });

  it("deduplicates matching text at the same location and keeps a disjoint repeat", () => {
    const page = nativePage("Café", 0.04);
    const words = [word("Cafe\u0301", 0.2), word("Café", 0.15, 0.7)];
    const outcome = mergeOcrWithPageText(page, { pageIndex: 0, words });
    expect(outcome.spans.map((span) => span.rect.left)).toEqual([0, 0.7]);
  });
});
