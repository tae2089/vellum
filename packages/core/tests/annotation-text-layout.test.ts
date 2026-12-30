import { describe, expect, it, vi } from "vitest";
import { layoutFreeText } from "../src/annotation-text-layout.js";

describe("shared display-point free-text layout (#1423)", () => {
  it("preserves explicit empty rows, indentation and interior whitespace", () => {
    expect(layoutFreeText("A\r\n  B\n\nC  D\r\tE", 200, 12).lines).toEqual([
      "A",
      "  B",
      "",
      "C  D",
      "    E",
    ]);
  });

  it("wraps whole words before splitting oversized tokens at grapheme boundaries", () => {
    const { lines, lineHeight } = layoutFreeText(
      "ONE TWO WWWWWW\n한글가나다\n👨‍👦e\u0301🟦",
      39,
      10,
    );
    expect(lines).toEqual(["ONE", "TWO", "WWW", "WWW", "한글", "가나", "다", "👨‍👦e\u0301🟦"]);
    expect(lineHeight).toBe(12.5);
  });

  it.each([
    ["e\u0301e\u0301", ["e\u0301", "e\u0301"]],
    ["👨‍👩‍👧‍👦", ["👨‍👩‍👧‍👦"]],
    ["🇰🇷🇺🇸", ["🇰🇷", "🇺🇸"]],
    ["👍🏽❤️", ["👍🏽", "❤️"]],
  ])("preserves grapheme wraps without Intl.Segmenter for %s #4194", (text, lines) => {
    const native = layoutFreeText(text, 20, 10);
    expect(native.lines).toEqual(lines);
    vi.stubGlobal(
      "Intl",
      Object.defineProperty(Object.create(Intl), "Segmenter", { value: undefined }),
    );
    try {
      expect(layoutFreeText(text, 20, 10)).toEqual(native);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the ASCII wrapping fast path #4194", () => {
    vi.stubGlobal(
      "Intl",
      Object.defineProperty(Object.create(Intl), "Segmenter", {
        get() {
          throw new Error("ASCII layout must skip Intl.Segmenter");
        },
      }),
    );
    try {
      expect(layoutFreeText("iiiWW", 20, 10).lines).toEqual(["iii", "W", "W"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["\u2028", "\u2029"])(
    "uses explicit Unicode separators for line and baseline positions",
    (separator) => {
      const expected = layoutFreeText("ab\ncd\n\n  ef\n", 200, 12);
      const actual = layoutFreeText(`ab${separator}cd\r\n${separator}  ef${separator}`, 200, 12);
      expect(actual).toEqual(expected);
      expect(actual.lines).toEqual(["ab", "cd", "", "  ef", ""]);
      expect(actual.baselines).toHaveLength(5);
    },
  );

  it("uses Helvetica metrics for supported accented Latin and WinAnsi glyphs #4196", () => {
    expect(layoutFreeText("eeee", 35, 10).lines).toEqual(["eeee"]);
    expect(layoutFreeText("éééé", 35, 10).lines).toEqual(["éééé"]);
    expect(layoutFreeText("e\u0301".repeat(4), 35, 10).lines).toEqual(["e\u0301".repeat(4)]);
    // Helvetica's accented i is wider than the unaccented ASCII i.
    expect(layoutFreeText("iiii", 20, 10).lines).toEqual(["iiii"]);
    expect(layoutFreeText("íííí", 20, 10).lines).toEqual(["ííí", "í"]);
    expect(layoutFreeText("œœ", 29, 10).lines).toEqual(["œœ"]);
  });

  it("estimates unsupported Latin diacritics from their base while keeping wide clusters #4196", () => {
    const text = "āāāā\n한글한글\n👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦";
    const native = layoutFreeText(text, 35, 10);
    expect(native.lines).toEqual(["āāāā", "한글", "한글", "👨‍👩‍👧‍👦👨‍👩‍👧‍👦", "👨‍👩‍👧‍👦"]);
    vi.stubGlobal(
      "Intl",
      Object.defineProperty(Object.create(Intl), "Segmenter", { value: undefined }),
    );
    try {
      expect(layoutFreeText(text, 35, 10)).toEqual(native);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses proportional glyph widths and handles a narrower box than a single glyph", () => {
    expect(layoutFreeText("iiiWW", 20, 10).lines).toEqual(["iii", "W", "W"]);
    expect(layoutFreeText("한글", 2, 12).lines).toEqual(["한", "글"]);
  });
});
