import { describe, expect, it, vi } from "vitest";
import {
  mergeOcrWithPageText,
  type OcrProvider,
  type PageTextContent,
  runDocumentOcr,
  searchMergedPages,
} from "../src/index.js";

describe("OCR plugin interface & text layer merge", () => {
  it("merges OCR words into scanned page while skipping overlapping native text and low confidence", () => {
    const existing: PageTextContent = {
      pageIndex: 0,
      pageWidth: 600,
      pageHeight: 800,
      fullText: "Header",
      spans: [
        {
          text: "Header",
          rect: { left: 0.1, top: 0.05, width: 0.2, height: 0.03 },
          fontSize: 18,
          charStart: 0,
          charEnd: 6,
        },
      ],
    };

    const merged = mergeOcrWithPageText(existing, {
      pageIndex: 0,
      words: [
        // Overlaps existing native "Header" -> should be skipped
        {
          text: "Header",
          rect: { left: 0.1, top: 0.05, width: 0.2, height: 0.03 },
          confidence: 0.98,
        },
        // Low confidence noise -> should be skipped
        { text: "???", rect: { left: 0.1, top: 0.2, width: 0.05, height: 0.02 }, confidence: 0.05 },
        // New scanned Korean & English words -> should be merged
        {
          text: "계약서",
          rect: { left: 0.1, top: 0.3, width: 0.18, height: 0.025 },
          confidence: 0.94,
        },
        {
          text: "Invoice",
          rect: { left: 0.32, top: 0.3, width: 0.16, height: 0.025 },
          confidence: 0.91,
        },
      ],
    });

    expect(merged.fullText).toBe("Header 계약서 Invoice");
    expect(merged.spans).toHaveLength(3);
    expect(merged.spans[1]?.text).toBe("계약서");
    expect(merged.spans[1]?.charStart).toBe(7);
    expect(merged.spans[1]?.charEnd).toBe(10);
    expect(merged.spans[2]?.text).toBe("Invoice");
  });

  it("runs pluggable OcrProvider over document pages and makes OCR text searchable", async () => {
    const provider: OcrProvider = {
      id: "mock-wasm-ocr",
      recognizePage: vi.fn(async (input) => ({
        pageIndex: input.pageIndex,
        language: "kor+eng",
        words: [
          {
            text: "ScannedTotal",
            rect: { left: 0.2, top: 0.4, width: 0.25, height: 0.03 },
            confidence: 0.95,
          },
        ],
      })),
    };

    const mergedPages = await runDocumentOcr(
      [
        {
          existing: {
            pageIndex: 0,
            pageWidth: 595,
            pageHeight: 842,
            fullText: "",
            spans: [],
          },
          input: {
            pageIndex: 0,
            pageWidth: 595,
            pageHeight: 842,
            imageData: new Uint8Array([137, 80, 78, 71]),
            mimeType: "image/png",
            languages: ["kor", "eng"],
          },
        },
      ],
      provider,
    );

    expect(provider.recognizePage).toHaveBeenCalledTimes(1);
    const search = searchMergedPages(mergedPages, "scannedtotal");
    expect(search.matches).toHaveLength(1);
    expect(search.matches[0]?.pageIndex).toBe(0);
    expect(search.matches[0]?.rects[0]?.left).toBeCloseTo(0.2);
  });
});
