import { describe, expect, it, vi } from "vitest";
import { VellumEngine } from "../src/engine.js";
import type { DocumentAdapter, PageTextContent } from "../src/types.js";
import { groupCharsIntoSpans, type RawCharBox } from "../src/worker/pdfium-text.js";

function makeChar(
  index: number,
  char: string,
  left: number,
  right: number,
  bottom: number,
  top: number,
  fontSize = 12,
): RawCharBox {
  return { index, char, left, right, bottom, top, fontSize };
}

describe("PDFium text extraction", () => {
  it("groups Korean and English chars on the same line into normalized top-left spans", () => {
    const pageW = 600;
    const pageH = 800;
    const chars: RawCharBox[] = [
      makeChar(0, "한", 60, 72, 700, 712, 12),
      makeChar(1, "글", 72, 84, 700, 712, 12),
      makeChar(2, " ", 0, 0, 0, 0, 12),
      makeChar(3, "P", 88, 96, 700, 712, 12),
      makeChar(4, "D", 96, 104, 700, 712, 12),
      makeChar(5, "F", 104, 112, 700, 712, 12),
      makeChar(6, "\n", 0, 0, 0, 0, 12),
      makeChar(7, "2", 60, 68, 660, 672, 12),
      makeChar(8, "줄", 68, 80, 660, 672, 12),
    ];

    const spans = groupCharsIntoSpans(chars, pageW, pageH);
    expect(spans).toHaveLength(2);

    expect(spans[0].text).toBe("한글 PDF");
    expect(spans[0].charStart).toBe(0);
    expect(spans[0].charEnd).toBe(5);
    expect(spans[0].rect.left).toBeCloseTo(60 / 600);
    expect(spans[0].rect.top).toBeCloseTo((800 - 712) / 800);
    expect(spans[0].rect.width).toBeCloseTo((112 - 60) / 600);
    expect(spans[0].rect.height).toBeCloseTo(12 / 800);

    expect(spans[1].text).toBe("2줄");
    expect(spans[1].charStart).toBe(7);
    expect(spans[1].charEnd).toBe(8);
  });

  it("splits spans when horizontal gap exceeds word spacing or baseline shifts", () => {
    const chars: RawCharBox[] = [
      makeChar(0, "A", 50, 60, 700, 712, 12),
      makeChar(1, "B", 120, 130, 700, 712, 12),
      makeChar(2, "C", 50, 60, 670, 682, 12),
    ];

    const spans = groupCharsIntoSpans(chars, 500, 800);
    expect(spans.map((s) => s.text)).toEqual(["A", "B", "C"]);
  });

  it("delegates VellumEngine.getPageText and falls back cleanly for non-text adapters", async () => {
    const expected: PageTextContent = {
      pageIndex: 0,
      pageWidth: 600,
      pageHeight: 800,
      fullText: "테스트",
      spans: [],
    };
    const textAdapter: DocumentAdapter = {
      id: "text-mock",
      canHandle: () => true,
      load: vi.fn(async () => ({
        title: "t.pdf",
        mimeType: "application/pdf",
        pageCount: 1,
        pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
        outline: [],
      })),
      renderPage: vi.fn(async () => undefined),
      getPageText: vi.fn(async () => expected),
      dispose: vi.fn(),
    };

    const engine = new VellumEngine({ adapters: [textAdapter] });
    await expect(engine.getPageText(0)).rejects.toMatchObject({ code: "DOCUMENT_NOT_LOADED" });

    await engine.load(new Uint8Array([1, 2, 3]));
    expect(await engine.getPageText(0)).toEqual(expected);

    const imageLikeAdapter: DocumentAdapter = {
      id: "img-mock",
      canHandle: () => true,
      load: textAdapter.load,
      renderPage: textAdapter.renderPage,
      dispose: vi.fn(),
    };
    const engine2 = new VellumEngine({ adapters: [imageLikeAdapter] });
    await engine2.load(new Uint8Array([1, 2, 3]));
    expect(await engine2.getPageText(0)).toEqual({
      pageIndex: 0,
      pageWidth: 600,
      pageHeight: 800,
      fullText: "",
      spans: [],
    });
  });
});
