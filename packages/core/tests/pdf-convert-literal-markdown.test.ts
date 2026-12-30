import { describe, expect, it } from "vitest";
import { extractPdfToMarkdown } from "../src/pdf-convert-export.js";
import { convertMarkdownToFormattedLines } from "../src/pdf-convert-inline.js";
import type { PageTextContent } from "../src/types.js";

function singleSpan(text: string, fontSize: number): PageTextContent {
  return {
    pageIndex: 0,
    pageWidth: 600,
    pageHeight: 800,
    fullText: text,
    spans: [
      {
        text,
        fontSize,
        charStart: 0,
        charEnd: text.length,
        rect: { left: 0, top: 0, width: 1, height: 1 },
      },
    ],
  };
}

describe("Markdown conversion of literal PDF text", () => {
  it("preserves inline link, code and emphasis punctuation", () => {
    const text = "[foo](bar) `x` **bold** __under__ \\path\\[part]";
    const markdown = extractPdfToMarkdown([singleSpan(text, 12)]);
    expect(convertMarkdownToFormattedLines(markdown, 11)).toMatchObject([{ text, size: 11 }]);
  });

  it.each(["\n", "\r\n", "\r"])(
    "keeps each line of an extracted body literal for %j",
    (lineBreak) => {
      const parts = ["A", "# Header", "~~~", "- Item", "> Quote", "1. Ordered", "```js"];
      const markdown = extractPdfToMarkdown([singleSpan(parts.join(lineBreak), 12)]);
      expect(markdown).toContain("\\# Header");
      expect(convertMarkdownToFormattedLines(markdown, 11)).toMatchObject(
        parts.map((text) => ({ text, size: 11 })),
      );
    },
  );

  it("keeps exported headings while preserving their literal punctuation", () => {
    const text = "Project `[x](y)`";
    const markdown = extractPdfToMarkdown([singleSpan(text, 18)]);
    expect(markdown.startsWith("## ")).toBe(true);
    expect(convertMarkdownToFormattedLines(markdown, 11)).toMatchObject([
      { text, size: 16, bold: true },
    ]);
  });
});
