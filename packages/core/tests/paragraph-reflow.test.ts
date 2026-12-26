import { describe, expect, it } from "vitest";
import { reflowParagraphLines } from "../src/worker/pdfium-image-edit.js";

describe("paragraph reflow without word boundaries (#1445)", () => {
  it.each([
    { text: "띄어쓰기없는한글문단", lines: ["띄어쓰", "기없는", "한글문", "단"] },
    { text: "这是一段没有空格的中文", lines: ["这是一", "段没有", "空格的", "中文"] },
  ])("wraps $text at three em using the default 12 pt size", ({ text, lines }) => {
    const actual = reflowParagraphLines(text, 36);
    expect(actual).toEqual(lines);
    expect(actual.join("")).toBe(text);
  });

  it.each([
    // W is 0.944 em, M is 0.833 em, and narrow i still consumes at least 0.55 em.
    { text: "WWWWW", width: 18, lines: ["W", "W", "W", "W", "W"] },
    { text: "MMMMM", width: 18, lines: ["MM", "MM", "M"] },
    { text: "iiiiiiii", width: 18, lines: ["iii", "iii", "ii"] },
    { text: "Mississippi", width: 25, lines: ["Miss", "issi", "ppi"] },
    { text: "W한i中🙂나A", width: 20, lines: ["W한", "i中", "🙂나", "A"] },
  ])("wraps the unbroken token $text by glyph advances", ({ text, width, lines }) => {
    const actual = reflowParagraphLines(text, width, 10);
    expect(actual).toEqual(lines);
    expect(actual.join("")).toBe(text);
  });

  it("preserves ordinary word boundaries when a complete word fits on the next line", () => {
    expect(reflowParagraphLines("one    two\tthree", 30, 10)).toEqual(["one", "two", "three"]);
    expect(reflowParagraphLines("앞쪽   한국어긴문장   끝말", 30, 10)).toEqual([
      "앞쪽",
      "한국어",
      "긴문장",
      "끝말",
    ]);
  });

  it("folds horizontal whitespace while preserving hard breaks and blank paragraphs", () => {
    const text = "\n   첫째   문단  \r\n\t  \r\n  Hello\t  world  \n\n";
    expect(reflowParagraphLines(text, 100, 10)).toEqual([
      "",
      "첫째 문단",
      "",
      "Hello world",
      "",
      "",
    ]);
    expect(reflowParagraphLines("한글문단\r\n中文段落\n", 20, 10)).toEqual([
      "한글",
      "문단",
      "中文",
      "段落",
      "",
    ]);
    expect(reflowParagraphLines("", 20)).toEqual([""]);
  });

  it.each([
    { label: "decomposed Hangul", glyphs: ["한", "글", "값"].map((ch) => ch.normalize("NFD")) },
    { label: "combining marks", glyphs: ["e\u0301", "n\u0303", "o\u0308\u0301"] },
    { label: "emoji", glyphs: ["👩🏽‍💻", "🇰🇷", "❤️", "👨‍👩‍👧‍👦", "👍🏽"] },
    { label: "supplementary ideographs", glyphs: ["𠮷", "野", "家"] },
  ])("keeps $label intact without normalizing the source", ({ glyphs }) => {
    const source = glyphs.join("");
    const lines = reflowParagraphLines(source, 10, 10);
    expect(lines).toEqual(glyphs);
    expect(lines.join("")).toBe(source);
  });

  it("counts each emoji cluster as one em, including modifiers, flags and joiners", () => {
    expect(reflowParagraphLines("👍🏽🇰🇷👩‍💻🙂한", 24, 12)).toEqual(["👍🏽🇰🇷", "👩‍💻🙂", "한"]);
  });

  it("gives a decomposed Hangul syllable the same advance as its precomposed form", () => {
    const source = "한글문단끝";
    expect(reflowParagraphLines(source.normalize("NFD"), 20, 10)).toEqual(
      ["한글", "문단", "끝"].map((line) => line.normalize("NFD")),
    );
  });

  it.each([-1, 0, 4])("enforces a one-em minimum when the box is %i pt", (width) => {
    expect(reflowParagraphLines("가中🙂ii", width, 10)).toEqual(["가", "中", "🙂", "i", "i"]);
  });

  it("preserves every character across repeated soft breaks and the final partial line", () => {
    const source = `${"첫글中文끝".repeat(32)}남`;
    const lines = reflowParagraphLines(source, 48, 12);
    expect(lines).toHaveLength(41);
    expect(lines.slice(0, -1).every((line) => line.length === 4)).toBe(true);
    expect(lines.at(-1)).toBe("남");
    expect(lines.join("")).toBe(source);
  });
});
