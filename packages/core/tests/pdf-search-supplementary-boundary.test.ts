import { describe, expect, it } from "vitest";
import { findCrossLineRanges } from "../src/worker/pdfium-search-collapse.js";

const phrase = /foo bar/gu;

describe("PDF cross-line whole-word boundaries with supplementary letters (#4248)", () => {
  it.each([
    { raw: "𠀀foo\nbar", start: 2 },
    { raw: "foo\nbar𠀀", start: 0 },
  ])("rejects the embedded phrase in $raw only in whole-word mode", ({ raw, start }) => {
    expect(findCrossLineRanges(raw, phrase, true, true)).toEqual([]);
    expect(findCrossLineRanges(raw, phrase, true, false)).toEqual([{ start, length: 7 }]);
  });

  it.each([
    { raw: "𠀀 foo\r\nbar 𠀀", start: 3, length: 8 },
    { raw: "𠀀(foo\nbar)𠀀", start: 3, length: 7 },
    { raw: "😀foo\nbar😀", start: 2, length: 7 },
  ])("retains a word boundary and UTF-16 offsets in $raw", ({ raw, start, length }) => {
    expect(findCrossLineRanges(raw, phrase, true, true)).toEqual([{ start, length }]);
  });

  it.each([
    { raw: "𠀀\u00adc\u00ado", start: 3 },
    { raw: "c\u00ado\u00ad𠀀", start: 0 },
  ])("rejects a fragment beside a supplementary letter across a join in $raw", ({ raw, start }) => {
    expect(findCrossLineRanges(raw, /co/gu, true, true)).toEqual([]);
    expect(findCrossLineRanges(raw, /co/gu, true, false)).toEqual([{ start, length: 3 }]);
  });

  it("retains a joined word between supplementary symbols", () => {
    expect(findCrossLineRanges("😀\u00adc\u00ado\u00ad😀", /co/gu, true, true)).toEqual([
      { start: 3, length: 3 },
    ]);
  });
});
