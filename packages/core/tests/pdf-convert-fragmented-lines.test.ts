import { describe, expect, it } from "vitest";
import { extractPdfToMarkdown, extractPdfToReflowHtml } from "../src/pdf-convert-export.js";
import type { PageTextContent, TextSpan } from "../src/types.js";

function span(text: string, charStart: number, left: number, top = 0.1): TextSpan {
  return {
    text,
    charStart,
    charEnd: charStart + text.length,
    fontSize: 12,
    rect: { left, top, width: 0.06, height: 0.025 },
  };
}

function page(fullText: string, spans: TextSpan[]): PageTextContent {
  return { pageIndex: 0, pageWidth: 600, pageHeight: 800, fullText, spans };
}

describe("PDF reflow line grouping", () => {
  it("reconstructs the same heading from mixed-font, word and character fragments", () => {
    const fullText = "Hello\u00a0 world";
    const first = { ...span("Hel", 0, 0.1), fontSize: 18 };
    const fragmented = page(fullText, [first, span("lo", 3, 0.16), span("world", 7, 0.23)]);
    const intact = page(fullText, [{ ...first, text: fullText, charEnd: fullText.length }]);
    expect(extractPdfToMarkdown([fragmented])).toBe(extractPdfToMarkdown([intact]));
    expect(extractPdfToReflowHtml([fragmented])).toBe(extractPdfToReflowHtml([intact]));
  });

  it("uses PDFium code-point offsets for supplementary characters", () => {
    const first = { ...span("𠮷", 0, 0.1), charEnd: 1 };
    const second = { ...span("田", 2, 0.17), charEnd: 3 };
    expect(extractPdfToMarkdown([page("𠮷 田", [first, second])])).toBe("𠮷 田");
  });

  it("keeps physical lines, logical separators, columns and table cells apart", () => {
    const tableCell = { tableIndex: 0, row: 0, column: 0 };
    const text = page("A B\nC D E F G", [
      span("A", 0, 0.1),
      span("B", 2, 0.17, 0.2),
      span("C", 4, 0.24, 0.2),
      span("D", 6, 0.65, 0.2),
      { ...span("E", 8, 0.72, 0.2), tableCell },
      { ...span("F", 10, 0.79, 0.2), tableCell },
      { ...span("G", 12, 0.86, 0.2), tableCell: { ...tableCell, column: 1 } },
    ]);
    expect(extractPdfToMarkdown([text])).toBe("A\n\nB\n\nC\n\nD\n\nE F\n\nG");
  });
});
