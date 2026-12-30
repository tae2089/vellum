import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import { extractPdfAttachments } from "../src/pdf-attachments.js";
import {
  createPdfFromCsv,
  createPdfFromHtml,
  createPdfFromImageRgba,
  createPdfFromMarkdown,
  createPdfPortfolio,
  extractPdfToMarkdown,
  extractPdfToReflowHtml,
  extractPdfToSvg,
} from "../src/pdf-convert-extract.js";
import type { PageTextContent } from "../src/types.js";

describe("Phase 35.3 — PDF Portfolio, multi-format conversion & Reflow/HTML/MD/SVG export", () => {
  it("generates valid PDFs from Markdown, HTML, CSV, and RGBA images", () => {
    const mdPdf = createPdfFromMarkdown("# Title\n\n- Item A\n- Item B\nBody paragraph");
    expect(new TextDecoder("utf-8").decode(mdPdf)).toContain("Title");
    expect(new TextDecoder("utf-8").decode(mdPdf).startsWith("%PDF-1.7")).toBe(true);

    const htmlPdf = createPdfFromHtml("<h1>Report</h1><p>Hello <b>World</b></p>");
    expect(new TextDecoder("utf-8").decode(htmlPdf)).toContain("Report");

    const csvPdf = createPdfFromCsv("Name,Score\nAlice,95\nBob,88", { title: "Scores" });
    expect(new TextDecoder("utf-8").decode(csvPdf)).toContain("Alice  |  95");

    const rgba = new Uint8Array(4 * 4 * 4).fill(200);
    const imgPdf = createPdfFromImageRgba(rgba, 4, 4);
    expect(new TextDecoder("utf-8").decode(imgPdf)).toContain("/Subtype /Image");
  });

  it("builds a PDF Portfolio (/Collection) whose attachments extract cleanly", async () => {
    const portfolio = createPdfPortfolio([
      {
        fileName: "summary.txt",
        mimeType: "text/plain",
        bytes: new TextEncoder().encode("Summary"),
      },
      {
        fileName: "data.json",
        mimeType: "application/json",
        bytes: new TextEncoder().encode('{"ok":true}'),
      },
    ]);
    const text = new TextDecoder("utf-8").decode(portfolio);
    expect(text).toContain("/Collection");
    const atts = await extractPdfAttachments(portfolio);
    expect(atts.map((a) => a.fileName).sort()).toEqual(["data.json", "summary.txt"]);
  });

  it("exports PageTextContent to Reflow HTML, Markdown, and positioned SVG", () => {
    const pages: PageTextContent[] = [
      {
        pageIndex: 0,
        pageWidth: 600,
        pageHeight: 800,
        fullText: "Heading\nBody <safe>",
        spans: [
          {
            text: "Heading",
            fontSize: 20,
            rect: { left: 0.1, top: 0.1, width: 0.4, height: 0.03 },
            charStart: 0,
            charEnd: 7,
          },
          {
            text: "Body <safe>",
            fontSize: 12,
            rect: { left: 0.1, top: 0.16, width: 0.5, height: 0.02 },
            charStart: 8,
            charEnd: 19,
          },
        ],
      },
    ];
    expect(extractPdfToReflowHtml(pages)).toContain("<h2>Heading</h2>");
    expect(extractPdfToReflowHtml(pages)).toContain("Body &lt;safe&gt;");
    expect(extractPdfToMarkdown(pages)).toContain("## Heading");
    expect(extractPdfToSvg(pages[0] as PageTextContent)).toContain("<svg");
  });
});

describe("RGBA PDF input validation (#4146)", () => {
  const opaqueRed = Uint8Array.of(255, 0, 0, 255);

  it("rejects a pixel view missing a whole pixel or an alpha byte", () => {
    const clamped = Uint8ClampedArray.of(9, 255, 0, 0, 255, 0, 24, 255, 0, 9);
    for (const rgba of [opaqueRed, clamped.subarray(1, 8)]) {
      const generate = () => createPdfFromImageRgba(rgba, 2, 1);
      expect(generate).toThrow(VellumError);
      expect(generate).toThrow(expect.objectContaining({ code: "RENDER_FAILED" }));
    }
  });

  it.each([
    { name: "zero width", width: 0, height: 1 },
    { name: "zero height", width: 1, height: 0 },
    { name: "negative width and height", width: -1, height: -1 },
    { name: "negative height", width: 1, height: -1 },
    { name: "fractional width", width: 1.25, height: 1 },
    { name: "fractional height", width: 1, height: 1.25 },
    { name: "NaN width", width: Number.NaN, height: 1 },
    { name: "infinite height", width: 1, height: Number.POSITIVE_INFINITY },
    { name: "unsafe width", width: Number.MAX_SAFE_INTEGER + 1, height: 1 },
    { name: "unsafe RGBA byte count", width: Number.MAX_SAFE_INTEGER, height: 2 },
  ])("rejects $name with a VellumError before allocating", ({ width, height }) => {
    const generate = () => createPdfFromImageRgba(opaqueRed, width, height);
    expect(generate).toThrow(VellumError);
    expect(generate).toThrow(expect.objectContaining({ code: "RENDER_FAILED" }));
  });

  it("ignores trailing bytes while preserving the exact image and alpha mask", () => {
    const twoPixels = Uint8Array.of(255, 0, 0, 255, 0, 24, 255, 0);
    const padded = Uint8ClampedArray.of(9, ...twoPixels, 3, 62, 7);
    const pdf = createPdfFromImageRgba(twoPixels, 2, 1);
    expect(createPdfFromImageRgba(padded.subarray(1), 2, 1)).toEqual(pdf);
    expect(new TextDecoder().decode(pdf)).toContain("/SMask ");
  });
});

describe.each([
  { format: "Markdown", input: "Sample text", convert: createPdfFromMarkdown, defaultSize: 11 },
  { format: "HTML", input: "<p>Sample text</p>", convert: createPdfFromHtml, defaultSize: 11 },
  { format: "CSV", input: "Sample text", convert: createPdfFromCsv, defaultSize: 10 },
])("#4145 $format PDF font size", ({ input, convert, defaultSize }) => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1])(
    "rejects fontSize %s even for an empty document",
    (fontSize) => {
      for (const source of [input, ""]) {
        const generate = () => convert(source, { fontSize });
        expect(generate).toThrow(VellumError);
        expect(generate).toThrow(expect.objectContaining({ code: "RENDER_FAILED" }));
      }
    },
  );

  it("keeps the format default when fontSize is omitted", () => {
    const pdf = convert(input);
    expect(new TextDecoder().decode(pdf)).toContain(`/F1 ${defaultSize} Tf`);
    expect(pdf).toEqual(convert(input, { fontSize: defaultSize }));
  });

  it.each([0.5, 12.375])("preserves the positive fractional point size %s", (fontSize) => {
    const out = new TextDecoder().decode(convert(input, { fontSize }));
    expect(out).toContain(`/F1 ${fontSize} Tf`);
    expect(out).toContain("(Sample text) Tj");
  });
});
