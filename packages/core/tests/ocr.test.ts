import { describe, expect, it, vi } from "vitest";
import {
  mergeOcrWithPageText,
  type OcrProvider,
  type PageTextContent,
  runDocumentOcr,
  runDocumentOcrWithReport,
  searchMergedPages,
} from "../src/index.js";

describe("OCR plugin interface & text layer merge", () => {
  const blankPage: PageTextContent = {
    pageIndex: 0,
    pageWidth: 600,
    pageHeight: 800,
    fullText: "",
    spans: [],
  };

  it.each([
    ["left", { left: -0.1, top: 0.3, width: 0.2, height: 0.2 }, 0, 0.3, 0.1, 0.2],
    ["top", { left: 0.3, top: -0.1, width: 0.2, height: 0.2 }, 0.3, 0, 0.2, 0.1],
    ["right", { left: 0.9, top: 0.3, width: 0.2, height: 0.2 }, 0.9, 0.3, 0.1, 0.2],
    ["bottom", { left: 0.3, top: 0.9, width: 0.2, height: 0.2 }, 0.3, 0.9, 0.2, 0.1],
    ["corner", { left: -0.1, top: -0.1, width: 0.2, height: 0.2 }, 0, 0, 0.1, 0.1],
    ["both ends", { left: -0.1, top: -0.1, width: 1.2, height: 1.2 }, 0, 0, 1, 1],
  ])(
    "uses only the intersection for an OCR word crossing the %s #4120",
    (_, rect, left, top, width, height) => {
      const merged = mergeOcrWithPageText(blankPage, {
        pageIndex: 0,
        words: [{ text: "Edge", rect }],
      });
      expect(merged.fullText).toBe("Edge");
      const hit = searchMergedPages([merged], "Edge").matches[0]?.rects[0];
      expect(hit).toMatchObject({ left, top });
      expect(hit?.width).toBeCloseTo(width);
      expect(hit?.height).toBeCloseTo(height);
    },
  );

  it("keeps a valid word and drops OCR words without a page intersection #4120", () => {
    const valid = { left: 0.3, top: 0.3, width: 0.2, height: 0.2 };
    const merged = mergeOcrWithPageText(blankPage, {
      pageIndex: 0,
      words: [
        { text: "Offpage", rect: { left: -0.3, top: 0.1, width: 0.2, height: 0.2 } },
        { text: "Offpage", rect: { ...valid, top: -0.3 } },
        { text: "Offpage", rect: { ...valid, left: 1.1 } },
        { text: "Offpage", rect: { ...valid, top: 1.1 } },
        { text: "Offpage", rect: { ...valid, left: -0.2 } },
        { text: "Offpage", rect: { ...valid, top: 1 } },
        { text: "Offpage", rect: { ...valid, width: 0 } },
        { text: "Offpage", rect: { ...valid, height: -0.2 } },
        { text: "Offpage", rect: { ...valid, width: Number.POSITIVE_INFINITY } },
        { text: "Offpage", rect: { ...valid, top: Number.NaN } },
        { text: "Visible", rect: valid },
      ],
    });
    expect(merged.fullText).toBe("Visible");
    expect(merged.spans).toHaveLength(1);
    expect(merged.spans[0]).toMatchObject({ rect: valid, charStart: 0, charEnd: 7 });
    expect(searchMergedPages([merged], "Offpage").matches).toHaveLength(0);
  });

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

  it("supports regex, wholeWord, and multi-word phrases without cross-page joins (#236-#238)", () => {
    const empty = (pageIndex: number): PageTextContent => ({
      pageIndex,
      pageWidth: 600,
      pageHeight: 800,
      fullText: "",
      spans: [],
    });
    const p0 = mergeOcrWithPageText(empty(0), {
      pageIndex: 0,
      words: [
        {
          text: "서울시",
          rect: { left: 0.1, top: 0.1, width: 0.1, height: 0.03 },
          confidence: 0.9,
        },
        { text: "2026", rect: { left: 0.25, top: 0.1, width: 0.1, height: 0.03 }, confidence: 0.9 },
      ],
    });
    const p1 = mergeOcrWithPageText(empty(1), {
      pageIndex: 1,
      words: [
        {
          text: "보고서",
          rect: { left: 0.1, top: 0.1, width: 0.1, height: 0.03 },
          confidence: 0.9,
        },
      ],
    });

    expect(searchMergedPages([p0, p1], "[0-9]+", { regex: true }).matches).toHaveLength(1);
    expect(searchMergedPages([p0, p1], "[0-9]+").matches).toHaveLength(0);
    expect(searchMergedPages([p0, p1], "서울", { wholeWord: true }).matches).toHaveLength(0);
    expect(searchMergedPages([p0, p1], "서울시", { wholeWord: true }).matches).toHaveLength(1);
    expect(searchMergedPages([p0, p1], "서울").matches).toHaveLength(1);

    const phrase = searchMergedPages([p0, p1], "서울시 2026");
    expect(phrase.matches).toHaveLength(1);
    expect(phrase.matches[0]?.rects).toHaveLength(2);
    expect(searchMergedPages([p0, p1], "2026 보고서").matches).toHaveLength(0);
  });

  it("finds composed and decomposed OCR words at their original boxes #4122", () => {
    const cafe = "café";
    const hangul = "한글";
    const words = [cafe.normalize("NFD"), hangul.normalize("NFD"), "suffix", cafe, hangul].map(
      (text, index) => ({
        text,
        rect: { left: 0.1, top: index / 10, width: 0.2, height: 0.04 },
      }),
    );
    const page = mergeOcrWithPageText(blankPage, { pageIndex: 0, words });
    expect(page.fullText).toBe(words.map(({ text }) => text).join(" "));
    for (const query of [cafe, cafe.normalize("NFD"), hangul, hangul.normalize("NFD"), "suffix"]) {
      const result = searchMergedPages([page], query);
      expect(result.query).toBe(query);
      expect(result.matches).toEqual(
        words
          .filter(({ text }) => text.normalize("NFC") === query.normalize("NFC"))
          .map(({ rect }) => ({ pageIndex: 0, rects: [rect] })),
      );
    }
    expect(searchMergedPages([page], `${cafe} ${hangul}`).matches).toEqual([
      { pageIndex: 0, rects: [words[0].rect, words[1].rect] },
      { pageIndex: 0, rects: [words[3].rect, words[4].rect] },
    ]);
  });

  it("restores partial OCR ranges and retains raw regex and whole-word search behavior #4122", () => {
    const nfc = "café";
    const nfd = nfc.normalize("NFD");
    const first = { left: 0.1, top: 0.1, width: 0.3, height: 0.04 };
    const second = { ...first, top: 0.2 };
    const page = mergeOcrWithPageText(blankPage, {
      pageIndex: 0,
      words: [
        { text: `x ${nfd} y`, rect: first },
        { text: `x${nfc} y`, rect: second },
      ],
    });
    const raw = searchMergedPages([page], nfd, { regex: true });
    expect(raw.matches).toHaveLength(1);
    expect(searchMergedPages([page], nfc, { wholeWord: true }).matches).toEqual(raw.matches);
    expect(searchMergedPages([page], nfc).matches).toHaveLength(2);
    expect(searchMergedPages([page], nfc, { regex: true, wholeWord: true }).matches).toHaveLength(
      0,
    );
    expect(searchMergedPages([page], nfc, { regex: true }).matches[0]?.rects[0]?.top).toBe(
      second.top,
    );
    expect(searchMergedPages([page], "CAFÉ", { caseSensitive: true }).matches).toHaveLength(0);
    expect(searchMergedPages([page], "CAFÉ", { wholeWord: true }).matches).toEqual(raw.matches);
  });

  it("preserves successful pages and existing text when middle or last page OCR fails (#251)", async () => {
    const failures: Array<{ pageIndex: number; error: string }> = [];
    const provider: OcrProvider = {
      id: "flaky-ocr",
      recognizePage: vi.fn(async (input) => {
        if (input.pageIndex === 1) throw new Error("timeout on page 2");
        if (input.pageIndex === 2) throw new Error("decode failed on page 3");
        return {
          pageIndex: input.pageIndex,
          words: [
            {
              text: "Recognized",
              rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.03 },
              confidence: 0.95,
            },
          ],
        };
      }),
    };
    const makeTask = (pageIndex: number, existingText = "") => ({
      existing: {
        pageIndex,
        pageWidth: 600,
        pageHeight: 800,
        fullText: existingText,
        spans: existingText
          ? [
              {
                text: existingText,
                rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.03 },
                fontSize: 12,
                charStart: 0,
                charEnd: existingText.length,
              },
            ]
          : [],
      },
      input: { pageIndex, pageWidth: 600, pageHeight: 800, imageData: new Uint8Array([1]) },
    });

    const report = await runDocumentOcrWithReport(
      [makeTask(0), makeTask(1, "KeepPage1"), makeTask(2, "KeepPage2")],
      provider,
      { onPageError: (f) => failures.push(f) },
    );

    expect(report.pages[0]?.fullText).toBe("Recognized");
    expect(report.pages[1]?.fullText).toBe("KeepPage1");
    expect(report.pages[2]?.fullText).toBe("KeepPage2");
    expect(report.failures.map((f) => f.pageIndex)).toEqual([1, 2]);
    expect(failures).toHaveLength(2);
  });
});
