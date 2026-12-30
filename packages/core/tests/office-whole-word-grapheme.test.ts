import { describe, expect, it, vi } from "vitest";
import { searchOfficePages } from "../src/adapters/office-search.js";
import type { SearchOptions, TextSpan } from "../src/types.js";

const rect = { left: 0.1, top: 0.2, width: 0.8, height: 0.05 };

function search(text: string, query: string, options?: SearchOptions) {
  const span: TextSpan = {
    text,
    charStart: 0,
    charEnd: text.length,
    fontSize: 12,
    rect,
  };
  const pages = [{ fullText: text, spans: [span] }];
  return searchOfficePages(
    query,
    options,
    () => pages,
    (page) => page,
  );
}

describe("Office whole-word grapheme boundaries (#4109)", () => {
  it.each([false, true])(
    "does not end a word before a Devanagari vowel (regex=%s)",
    async (regex) => {
      const options = { wholeWord: true, regex };
      expect((await search("कि", "क", options)).matches).toHaveLength(0);
      const result = await search("कि", "कि", options);
      expect(result.matches).toEqual([{ pageIndex: 0, rects: [rect] }]);

      const standalone = await search("(क), कि; क!", "क", options);
      expect(standalone.matches).toHaveLength(2);
    },
  );

  it("preserves the original partial match and highlight when whole-word is disabled", async () => {
    const result = await search("कि", "क");
    expect(result.matches).toEqual([
      {
        pageIndex: 0,
        rects: [{ ...rect, width: rect.width / 2 }],
      },
    ]);
  });

  it("maps lifelike NFC literal matches back to the original UTF-16 offsets", async () => {
    const raw = "😀 Cafe\u0301 (कि), क!";
    const piece = "Café (कि)";
    const start = raw.indexOf("Cafe");
    const end = raw.indexOf(")") + 1;
    const [match] = (await search(raw, piece, { wholeWord: true })).matches;
    expect(match?.rects[0]).toMatchObject({ top: rect.top, height: rect.height });
    expect(match?.rects[0]?.left).toBeCloseTo(rect.left + (rect.width * start) / raw.length, 10);
    expect(match?.rects[0]?.width).toBeCloseTo((rect.width * (end - start)) / raw.length, 10);
  });

  it.each([false, true])(
    "finds an overlapping valid pair after rejecting a ZWJ-internal candidate (regex=%s)",
    async (regex) => {
      const source = "👩‍👩👩👩";
      const options = { wholeWord: true, regex };
      const { matches } = await search(source, "👩👩", options);
      expect(matches).toHaveLength(1);
      const finalPairs = matches[0]?.rects[0];
      expect(finalPairs?.left).toBeCloseTo(
        rect.left + (rect.width * "👩‍👩".length) / source.length,
        10,
      );
      expect(finalPairs?.width).toBeCloseTo((rect.width * "👩👩".length) / source.length, 10);
      expect((await search("👩‍👩", "👩", options)).matches).toHaveLength(0);
      expect((await search("👩‍👩", "👩", { regex })).matches).toHaveLength(2);
    },
  );

  it("preserves existing Latin, Korean, punctuation, digit, and underscore boundaries", async () => {
    const text = "(alpha), alphabet alpha42 alpha_beta — (한글), 한글책 한글_1";
    expect((await search(text, "alpha", { wholeWord: true })).matches).toHaveLength(1);
    expect((await search(text, "한글", { wholeWord: true })).matches).toHaveLength(1);
    expect((await search(text, "alpha")).matches).toHaveLength(4);
  });

  it("still considers marks when the runtime has no grapheme segmenter", async () => {
    vi.stubGlobal("Intl", { ["Segmenter"]: undefined });
    try {
      expect((await search("कि", "क", { wholeWord: true })).matches).toHaveLength(0);
      expect((await search("कि", "कि", { wholeWord: true })).matches).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
