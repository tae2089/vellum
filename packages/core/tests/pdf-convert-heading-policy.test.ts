import { describe, expect, it } from "vitest";
import {
  extractPdfToMarkdown,
  extractPdfToReflowHtml,
  type PageTextContent,
  type PdfTextExportOptions,
} from "../src/index.js";

function page(pageIndex: number, text: string, fontSize: number): PageTextContent {
  return {
    pageIndex,
    pageWidth: 600,
    pageHeight: 800,
    fullText: text,
    spans: [
      {
        text,
        fontSize,
        charStart: 0,
        charEnd: text.length,
        rect: { left: 0.1, top: 0.15, width: 0.28, height: 0.025 },
      },
    ],
  };
}

const pages = [page(0, "Large body text", 18), page(1, "Small heading", 14), page(1, "Body", 9)];

describe("PDF export heading policy", () => {
  it("preserves the legacy threshold when no policy is supplied", () => {
    expect(extractPdfToMarkdown(pages)).toBe(
      "## Large body text\n\n---\n\nSmall heading\n\n---\n\nBody",
    );
    expect(extractPdfToReflowHtml(pages)).toContain("<h2>Large body text</h2>");
  });

  it("uses the same caller-supplied, page-aware policy in both formats", () => {
    const options: PdfTextExportOptions = {
      isHeading: ({ fontSize }, pageIndex) => fontSize >= (pageIndex === 0 ? 20 : 13),
    };
    expect(extractPdfToMarkdown(pages, options)).toBe(
      "Large body text\n\n---\n\n## Small heading\n\n---\n\nBody",
    );
    const html = extractPdfToReflowHtml(pages, options);
    expect(html).toContain("<p>Large body text</p>");
    expect(html).toContain("<h2>Small heading</h2>");
    expect(html).toContain("<p>Body</p>");
  });
});
