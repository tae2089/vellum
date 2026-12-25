import { describe, expect, it, vi } from "vitest";
import {
  buildInvisibleOcrTextStream,
  exportSearchablePdf,
  LazyWasmOcrProvider,
} from "../src/searchable-pdf.js";

const SCAN_PDF = new TextEncoder().encode(
  [
    "%PDF-1.7",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R >> endobj",
    "4 0 obj << /Length 4 >>\nstream\nq Q\nendstream endobj",
    "xref\n0 5\n0000000000 65535 f ",
    "trailer << /Size 5 /Root 1 0 R >>",
    "startxref\n120\n%%EOF\n",
  ].join("\n"),
);

describe("searchable-pdf & LazyWasmOcrProvider", () => {
  it("lazy-loads OCR runtime once using assetsPath traineddata URLs and disposes cleanly", async () => {
    const dispose = vi.fn();
    const recognize = vi.fn(async () => [
      { text: "Scanned", rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.04 }, confidence: 0.9 },
    ]);
    const loadRuntime = vi.fn(async () => ({ recognize, dispose }));

    const provider = new LazyWasmOcrProvider({
      assetsPath: "/custom-assets/",
      languages: ["eng", "kor"],
      loadRuntime,
    });
    expect(provider.getTrainedDataUrls()).toEqual([
      "/custom-assets/ocr/eng.traineddata",
      "/custom-assets/ocr/kor.traineddata",
    ]);
    expect(loadRuntime).not.toHaveBeenCalled();

    const r1 = await provider.recognizePage({
      pageIndex: 0,
      pageWidth: 600,
      pageHeight: 800,
      imageData: new Uint8Array([1, 2, 3]),
    });
    const r2 = await provider.recognizePage({
      pageIndex: 1,
      pageWidth: 600,
      pageHeight: 800,
      imageData: new Uint8Array([4, 5, 6]),
    });
    expect(loadRuntime).toHaveBeenCalledTimes(1);
    expect(r1.language).toBe("eng+kor");
    expect(r2.words[0]?.text).toBe("Scanned");

    provider.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("emits invisible 3 Tr PDF operators with UTF-16BE hex operands for ASCII and Korean words", () => {
    const stream = buildInvisibleOcrTextStream(
      [
        {
          text: "Invoice (2026)",
          rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
          confidence: 0.95,
        },
        {
          text: "영수증",
          rect: { left: 0.4, top: 0.1, width: 0.15, height: 0.05 },
          confidence: 0.9,
        },
        {
          text: "noise",
          rect: { left: 0.7, top: 0.1, width: 0.1, height: 0.03 },
          confidence: 0.05,
        },
      ],
      600,
      800,
    );
    expect(stream).toContain("3 Tr");
    expect(stream).toContain("/F_OCR");
    expect(stream).toContain("<0049006E0076006F006900630065");
    expect(stream).toContain("<C601C218C99D>");
    expect(stream).not.toContain("FEFF");
    expect(stream).not.toContain("006E006F006900730065");
  });

  it("appends searchable 3 Tr overlay stream with Type0 /ToUnicode /F_OCR font while keeping /Contents", () => {
    const updated = exportSearchablePdf(
      SCAN_PDF,
      [
        {
          pageIndex: 0,
          words: [
            {
              text: "SearchableToken",
              rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.05 },
              confidence: 0.98,
            },
          ],
        },
      ],
      [{ width: 600, height: 800 }],
    );

    const text = new TextDecoder("latin1").decode(updated);
    expect(text).toContain("/Subtype /Type0");
    expect(text).toContain("/Encoding /Identity-H");
    expect(text).toContain("/ToUnicode");
    expect(text).toContain("3 Tr");
    expect(text).toContain("<00530065006100720063006800610062006C00650054006F006B0065006E> Tj");
    expect(text).toContain("/Contents [8 0 R 4 0 R 9 0 R 10 0 R]");
    expect(text).toContain("/Resources << /Font << /F_OCR 7 0 R >> >>");
    expect(text).toContain("/Prev 120");
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
