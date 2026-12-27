import { describe, expect, it, vi } from "vitest";
import { VellumError } from "../src/errors.js";
import {
  mergeOcrWithPageText,
  type OcrPageFailure,
  type OcrPageResult,
  type OcrProvider,
  runDocumentOcrWithReport,
  searchMergedPages,
} from "../src/ocr.js";
import { exportSearchablePdf } from "../src/searchable-pdf.js";
import type { PageTextContent } from "../src/types.js";

function makePage(pageIndex: number, text = "", width = 100, height = 100): PageTextContent {
  return {
    pageIndex,
    pageWidth: width,
    pageHeight: height,
    fullText: text,
    spans: text
      ? [
          {
            text,
            rect: { left: 0, top: 0, width: 0.1, height: 0.1 },
            fontSize: 10,
            charStart: 0,
            charEnd: text.length,
          },
        ]
      : [],
  };
}

function makeTask(pageIndex: number, existingText = "", inputPageIndex = pageIndex) {
  return {
    existing: makePage(pageIndex, existingText),
    input: {
      pageIndex: inputPageIndex,
      pageWidth: 100,
      pageHeight: 100,
      imageData: new Uint8Array([1, 2, 3, 4]),
    },
  };
}

function makeSyntheticScannedPdf(pageStreams: readonly string[]): Uint8Array {
  const objs: string[] = [];
  const kids: string[] = [];
  const pageObjNums: number[] = [];
  // Obj 1: Catalog, Obj 2: Pages
  objs.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objs.push(""); // placeholder for obj 2
  let nextObj = 3;
  for (const stream of pageStreams) {
    const pageNum = nextObj++;
    const contentNum = nextObj++;
    kids.push(`${pageNum} 0 R`);
    pageObjNums.push(pageNum);
    objs.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${contentNum} 0 R >>\nendobj\n`,
    );
    objs.push(
      `${contentNum} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  }
  objs[1] = `2 0 obj\n<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageStreams.length} >>\nendobj\n`;
  let out = "%PDF-1.7\n";
  const offs = [0];
  for (const obj of objs) {
    offs.push(out.length);
    out += obj;
  }
  const xref = out.length;
  out += `xref\n0 ${offs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offs.length; i++) {
    out += `${String(offs[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${offs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

function encodeUtf16BeHex(value: string): string {
  let hex = "";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

describe("Phase 96-1: OCR summary (#1139), threshold (#1234), timeout/cancel (#1334), pageIndex (#1344), overlap (#1348)", () => {
  it("#1139: produces optional textless pre-merge summary distinguishing empty/failed/blocked/missing confidence", async () => {
    const provider: OcrProvider = {
      id: "mock-ocr",
      recognizePage: vi.fn(async (input): Promise<OcrPageResult> => {
        if (input.pageIndex === 0) {
          return {
            pageIndex: 0,
            words: [
              // Overlaps native "Existing" -> excluded by merge, MUST still be counted pre-merge
              {
                text: "SENSITIVE_OVERLAP",
                rect: { left: 0, top: 0, width: 0.1, height: 0.1 },
                confidence: 0.95,
              },
              // Exact boundary === 0.5 -> atOrAboveThreshold
              {
                text: "SENSITIVE_BOUNDARY",
                rect: { left: 0.2, top: 0.2, width: 0.1, height: 0.1 },
                confidence: 0.5,
              },
              // Duplicate at same location -> excluded by merge, MUST still be counted pre-merge
              {
                text: "SENSITIVE_BOUNDARY",
                rect: { left: 0.2, top: 0.2, width: 0.1, height: 0.1 },
                confidence: 0.5,
              },
              // Below threshold -> belowThreshold
              {
                text: "SENSITIVE_LOW",
                rect: { left: 0.4, top: 0.2, width: 0.1, height: 0.1 },
                confidence: 0.49,
              },
              // Missing / non-finite -> missingConfidence (never high confidence)
              {
                text: "SENSITIVE_UNDEF",
                rect: { left: 0.6, top: 0.2, width: 0.1, height: 0.1 },
              },
              {
                text: "SENSITIVE_NAN",
                rect: { left: 0.8, top: 0.2, width: 0.1, height: 0.1 },
                confidence: Number.NaN,
              },
              // Whitespace-only ignored
              {
                text: "   ",
                rect: { left: 0.1, top: 0.4, width: 0.1, height: 0.1 },
                confidence: 1,
              },
            ],
          };
        }
        if (input.pageIndex === 1) {
          return { pageIndex: 1, words: [] };
        }
        throw new Error("SECRET_RAW_ERROR_DETAIL");
      }),
    };

    const tasks = [makeTask(0, "Existing"), makeTask(1, ""), makeTask(2, "Keep2")];
    const withoutSummary = await runDocumentOcrWithReport(tasks, provider, { minConfidence: 0.5 });
    expect(withoutSummary.summary).toBeUndefined();

    const withSummary = await runDocumentOcrWithReport(tasks, provider, {
      minConfidence: 0.5,
      includeSummary: true,
    });
    expect(withSummary.pages).toEqual(withoutSummary.pages);
    expect(withSummary.pages[0]?.fullText).toBe(
      "Existing SENSITIVE_BOUNDARY SENSITIVE_UNDEF SENSITIVE_NAN",
    );
    expect(withSummary.summary).toBeDefined();
    expect(withSummary.summary?.accuracyGuaranteed).toBe(false);
    expect(withSummary.summary?.disclaimer).toMatch(/do not guarantee recognition accuracy/i);
    expect(withSummary.summary?.minConfidence).toBe(0.5);
    expect(withSummary.summary?.pages).toEqual([
      {
        pageIndex: 0,
        status: "recognized",
        atOrAboveThreshold: 3,
        belowThreshold: 1,
        missingConfidence: 2,
        totalWords: 6,
        needsReview: true,
      },
      {
        pageIndex: 1,
        status: "empty",
        atOrAboveThreshold: 0,
        belowThreshold: 0,
        missingConfidence: 0,
        totalWords: 0,
        needsReview: false,
      },
      {
        pageIndex: 2,
        status: "failed",
        atOrAboveThreshold: 0,
        belowThreshold: 0,
        missingConfidence: 0,
        totalWords: 0,
        needsReview: true,
      },
    ]);
    expect(withSummary.summary?.totals).toEqual({
      pages: 3,
      recognizedPages: 1,
      emptyPages: 1,
      failedPages: 1,
      blockedPages: 0,
      cancelledPages: 0,
      atOrAboveThreshold: 3,
      belowThreshold: 1,
      missingConfidence: 2,
      totalWords: 6,
    });

    const serialized = JSON.stringify(withSummary.summary);
    expect(serialized).not.toContain("SENSITIVE_");
    expect(serialized).not.toContain("Existing");
    expect(serialized).not.toContain("Keep2");
    expect(serialized).not.toContain("SECRET_RAW_ERROR_DETAIL");
    expect(serialized).not.toContain("rect");
    expect(serialized).not.toContain("imageData");

    const blocked = await runDocumentOcrWithReport(tasks, provider, {
      localOnly: true,
      providerLocality: { "mock-ocr": "remote" },
      includeSummary: true,
    });
    expect(blocked.summary?.totals.blockedPages).toBe(3);
    expect(blocked.summary?.pages.every((p) => p.status === "blocked" && p.needsReview)).toBe(true);
    expect(JSON.stringify(blocked.summary)).not.toContain("localOnly");
  });

  it("#1234: searchable PDF reflects default, custom, and all-excluded thresholds while preserving originals", () => {
    const drawScan = "q 0.9 g 0 0 600 800 re f Q";
    const nativeTextStream = "BT /F1 12 Tf 50 700 Td (NATIVE_KEEP) Tj ET";
    const pdf = makeSyntheticScannedPdf([drawScan, drawScan, nativeTextStream]);
    const pageSizes = [
      { width: 600, height: 800 },
      { width: 600, height: 800 },
      { width: 600, height: 800 },
    ];
    const ocrPages: OcrPageResult[] = [
      {
        pageIndex: 0,
        words: [
          {
            text: "BELOW15",
            rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.04 },
            confidence: 0.15,
          },
          {
            text: "BOUND20",
            rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.04 },
            confidence: 0.2,
          },
          {
            text: "MID50",
            rect: { left: 0.1, top: 0.3, width: 0.2, height: 0.04 },
            confidence: 0.5,
          },
          {
            text: "BOUND70",
            rect: { left: 0.1, top: 0.4, width: 0.2, height: 0.04 },
            confidence: 0.7,
          },
          {
            text: "HIGH90",
            rect: { left: 0.1, top: 0.5, width: 0.2, height: 0.04 },
            confidence: 0.9,
          },
          { text: "NOCONF", rect: { left: 0.1, top: 0.6, width: 0.2, height: 0.04 } },
        ],
      },
      {
        pageIndex: 1,
        words: [
          {
            text: "P1LOW10",
            rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.04 },
            confidence: 0.1,
          },
          {
            text: "P1LOW40",
            rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.04 },
            confidence: 0.4,
          },
        ],
      },
      {
        pageIndex: 2,
        words: [
          {
            text: "P2BOUND70",
            rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.04 },
            confidence: 0.7,
          },
          {
            text: "P2HIGH85",
            rect: { left: 0.1, top: 0.3, width: 0.2, height: 0.04 },
            confidence: 0.85,
          },
        ],
      },
    ];

    // Default threshold (0.2)
    const defaultText = new TextDecoder("latin1").decode(
      exportSearchablePdf(pdf, ocrPages, pageSizes),
    );
    expect(defaultText).not.toContain(encodeUtf16BeHex("BELOW15"));
    expect(defaultText).not.toContain(encodeUtf16BeHex("P1LOW10"));
    for (const token of [
      "BOUND20",
      "MID50",
      "BOUND70",
      "HIGH90",
      "NOCONF",
      "P1LOW40",
      "P2BOUND70",
      "P2HIGH85",
    ]) {
      expect(defaultText).toContain(encodeUtf16BeHex(token));
    }
    expect(defaultText).toContain(drawScan);
    expect(defaultText).toContain("NATIVE_KEEP");

    // Custom threshold (0.7)
    const customText = new TextDecoder("latin1").decode(
      exportSearchablePdf(pdf, ocrPages, pageSizes, { minConfidence: 0.7 }),
    );
    for (const absent of ["BELOW15", "BOUND20", "MID50", "P1LOW10", "P1LOW40"]) {
      expect(customText).not.toContain(encodeUtf16BeHex(absent));
    }
    for (const present of ["BOUND70", "HIGH90", "NOCONF", "P2BOUND70", "P2HIGH85"]) {
      expect(customText).toContain(encodeUtf16BeHex(present));
    }
    expect(customText).toContain(drawScan);
    expect(customText).toContain("NATIVE_KEEP");

    // All-excluded case (no undefined-confidence words, threshold above max)
    const allFinite = ocrPages.map((p) => ({
      ...p,
      words: p.words.filter((w) => w.confidence !== undefined),
    }));
    const excludedBytes = exportSearchablePdf(pdf, allFinite, pageSizes, { minConfidence: 0.95 });
    expect(excludedBytes).toBe(pdf);
    expect(new TextDecoder("latin1").decode(excludedBytes)).not.toContain("/F_OCR");
  });

  it("#1334: times out hanging/delayed pages, continues remaining pages, and stops on AbortSignal cancel", async () => {
    const signals: AbortSignal[] = [];
    const errors: OcrPageFailure[] = [];
    const provider: OcrProvider = {
      id: "timing-ocr",
      recognizePage: vi.fn((input) => {
        if (input.signal) signals.push(input.signal);
        if (input.pageIndex === 0) {
          return new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  pageIndex: 0,
                  words: [
                    {
                      text: "FastPage0",
                      rect: { left: 0.2, top: 0.2, width: 0.1, height: 0.1 },
                      confidence: 0.9,
                    },
                  ],
                }),
              10,
            ),
          );
        }
        if (input.pageIndex === 1) {
          // Hang indefinitely
          return new Promise(() => {});
        }
        return Promise.resolve({
          pageIndex: 2,
          words: [
            {
              text: "Page2Ok",
              rect: { left: 0.2, top: 0.2, width: 0.1, height: 0.1 },
              confidence: 0.9,
            },
          ],
        });
      }),
    };

    const timeoutReport = await runDocumentOcrWithReport(
      [makeTask(0, "P0"), makeTask(1, "KeepP1"), makeTask(2, "P2")],
      provider,
      {
        pageTimeoutMs: 40,
        includeSummary: true,
        onPageError: (f) => errors.push(f),
      },
    );
    expect(timeoutReport.cancelled).toBeUndefined();
    expect(timeoutReport.pages[0]?.fullText).toBe("P0 FastPage0");
    expect(timeoutReport.pages[1]?.fullText).toBe("KeepP1");
    expect(timeoutReport.pages[2]?.fullText).toBe("P2 Page2Ok");
    expect(timeoutReport.failures).toHaveLength(1);
    expect(timeoutReport.failures[0]?.pageIndex).toBe(1);
    expect(timeoutReport.failures[0]?.error).toMatch(/timed out/i);
    expect(errors).toHaveLength(1);
    expect(signals[1]?.aborted).toBe(true);
    expect(timeoutReport.summary?.pages.map((p) => p.status)).toEqual([
      "recognized",
      "failed",
      "recognized",
    ]);

    // Pre-aborted job dispatches zero requests
    const preAborted = new AbortController();
    preAborted.abort();
    const zeroCalls = vi.fn(async () => ({ pageIndex: 0, words: [] }));
    const preCancelReport = await runDocumentOcrWithReport(
      [makeTask(0, "Stay0"), makeTask(1, "Stay1")],
      { id: "never", recognizePage: zeroCalls },
      { signal: preAborted.signal, includeSummary: true },
    );
    expect(zeroCalls).not.toHaveBeenCalled();
    expect(preCancelReport.cancelled).toBe(true);
    expect(preCancelReport.pages.map((p) => p.fullText)).toEqual(["Stay0", "Stay1"]);
    expect(preCancelReport.summary?.totals.cancelledPages).toBe(2);

    // Mid-run cancel: ignores late result on page 0 and never dispatches pages 1 or 2
    const midController = new AbortController();
    const calledPages: number[] = [];
    let resolveLate: ((value: OcrPageResult) => void) | undefined;
    const midReportPromise = runDocumentOcrWithReport(
      [makeTask(0, "Orig0"), makeTask(1, "Orig1"), makeTask(2, "Orig2")],
      {
        id: "late-ocr",
        recognizePage: (input) => {
          calledPages.push(input.pageIndex);
          return new Promise<OcrPageResult>((resolve) => {
            resolveLate = resolve;
          });
        },
      },
      { signal: midController.signal, includeSummary: true },
    );
    await Promise.resolve();
    midController.abort();
    resolveLate?.({
      pageIndex: 0,
      words: [
        {
          text: "LATE_IGNORED",
          rect: { left: 0.5, top: 0.5, width: 0.1, height: 0.1 },
          confidence: 0.99,
        },
      ],
    });
    const midReport = await midReportPromise;
    expect(calledPages).toEqual([0]);
    expect(midReport.cancelled).toBe(true);
    expect(midReport.pages.map((p) => p.fullText)).toEqual(["Orig0", "Orig1", "Orig2"]);
    expect(midReport.summary?.totals.cancelledPages).toBe(3);

    await expect(
      runDocumentOcrWithReport([makeTask(0)], provider, { pageTimeoutMs: 0 }),
    ).rejects.toThrow(VellumError);
  });

  it("#1344: rejects mismatched input/existing/result pageIndex without corrupting valid pages", async () => {
    const errors: OcrPageFailure[] = [];
    const calledPages: number[] = [];
    const provider: OcrProvider = {
      id: "mismatch-ocr",
      recognizePage: vi.fn(async (input): Promise<OcrPageResult> => {
        calledPages.push(input.pageIndex);
        if (input.pageIndex === 0) {
          return {
            pageIndex: 1, // wrong pageIndex returned!
            words: [
              {
                text: "B",
                rect: { left: 0.5, top: 0.5, width: 0.1, height: 0.1 },
                confidence: 0.9,
              },
            ],
          };
        }
        return {
          pageIndex: input.pageIndex,
          words: [
            {
              text: "VALID2",
              rect: { left: 0.5, top: 0.5, width: 0.1, height: 0.1 },
              confidence: 0.9,
            },
          ],
        };
      }),
    };

    const report = await runDocumentOcrWithReport(
      [
        makeTask(0, "A", 0), // result mismatch (0 vs returned 1)
        makeTask(1, "Keep1", 99), // input mismatch (1 vs 99) -> provider must not be called
        makeTask(2, "Keep2", 2), // valid page
      ],
      provider,
      { includeSummary: true, onPageError: (f) => errors.push(f) },
    );

    expect(calledPages).toEqual([0, 2]);
    expect(report.pages[0]?.fullText).toBe("A");
    expect(report.pages[1]?.fullText).toBe("Keep1");
    expect(report.pages[2]?.fullText).toBe("Keep2 VALID2");
    expect(searchMergedPages(report.pages, "B").matches).toHaveLength(0);
    expect(searchMergedPages(report.pages, "VALID2").matches).toHaveLength(1);
    expect(report.failures.map((f) => f.pageIndex)).toEqual([0, 1]);
    expect(errors).toHaveLength(2);
    expect(report.summary?.pages[0]).toMatchObject({
      status: "failed",
      totalWords: 0,
      needsReview: true,
    });
    expect(report.summary?.pages[1]).toMatchObject({
      status: "failed",
      totalWords: 0,
      needsReview: true,
    });
    expect(report.summary?.pages[2]).toMatchObject({ status: "recognized", totalWords: 1 });

    expect(() => mergeOcrWithPageText(makePage(0, "A"), { pageIndex: 1, words: [] })).toThrowError(
      VellumError,
    );
  });

  it("#1348: keeps disjoint words at threshold 0, deduplicates same-box duplicates, and keeps distinct repeats", () => {
    const existing = makePage(0, "A", 100, 100);
    const sameBoxDuplicates: OcrPageResult = {
      pageIndex: 0,
      words: [
        { text: "B", rect: { left: 0.5, top: 0.5, width: 0.1, height: 0.1 }, confidence: 0.9 },
        { text: "B", rect: { left: 0.5, top: 0.5, width: 0.1, height: 0.1 }, confidence: 0.9 },
      ],
    };

    for (const threshold of [0, 0.01, 0.5]) {
      const merged = mergeOcrWithPageText(existing, sameBoxDuplicates, {
        overlapThreshold: threshold,
      });
      expect(merged.fullText).toBe("A B");
      expect(searchMergedPages([merged], "B").matches).toHaveLength(1);
    }

    const distinctRepeats: OcrPageResult = {
      pageIndex: 0,
      words: [
        { text: "B", rect: { left: 0.5, top: 0.5, width: 0.1, height: 0.1 }, confidence: 0.9 },
        { text: "B", rect: { left: 0.7, top: 0.5, width: 0.1, height: 0.1 }, confidence: 0.9 },
      ],
    };
    for (const threshold of [0, 0.01, 0.5]) {
      const merged = mergeOcrWithPageText(existing, distinctRepeats, {
        overlapThreshold: threshold,
      });
      expect(merged.fullText).toBe("A B B");
      expect(searchMergedPages([merged], "B").matches).toHaveLength(2);
    }

    // Actual partial overlap (ratio 0.25) with existing native span A(0,0,0.1,0.1)
    const partialOverlap: OcrPageResult = {
      pageIndex: 0,
      words: [
        { text: "EDGE", rect: { left: 0.05, top: 0.05, width: 0.1, height: 0.1 }, confidence: 0.9 },
      ],
    };
    expect(mergeOcrWithPageText(existing, partialOverlap, { overlapThreshold: 0 }).fullText).toBe(
      "A",
    );
    expect(
      mergeOcrWithPageText(existing, partialOverlap, { overlapThreshold: 0.01 }).fullText,
    ).toBe("A");
    expect(mergeOcrWithPageText(existing, partialOverlap, { overlapThreshold: 0.5 }).fullText).toBe(
      "A EDGE",
    );
  });
});
