import { describe, expect, it } from "vitest";
import { measurePptxRunText } from "../../src/adapters/pptx/pptx-text-layout.js";
import { drawSingleRun } from "../../src/adapters/pptx/pptx-text-render.js";

const family = "👨‍👩‍👧‍👦";
const flag = "🇰🇷";
/** A font where every code point is 10 wide but a cluster shapes into one 10 wide glyph. */
const width = (text: string) => [...new Intl.Segmenter().segment(text)].length * 10;
const paint = (text: string, spacing: number, extra: number) => {
  const painted: Array<[string, number]> = [];
  const ctx = {
    font: "",
    measureText: (value: string) => ({ width: width(value) }),
    fillText: (value: string, x: number) => painted.push([value, x]),
    fillRect: () => {},
  } as unknown as CanvasRenderingContext2D;
  const run = { text, x: 0, width: width(text), fontSize: 10, bold: false, color: "#000000" };
  const total = drawSingleRun(ctx, { ...run, letterSpacingPt: spacing }, 0, 20, "serif", extra);
  return { painted, total };
};

describe("PPTX justified and spaced lines keep grapheme clusters #3454", () => {
  it("spaces clusters, not code points", () => {
    const { painted, total } = paint(`${family}${flag}`, 3, 0);
    expect(painted).toEqual([
      [family, 0],
      [flag, 13],
    ]);
    expect(total).toBe(26);
    const run = { bold: false, letterSpacingPt: 3 };
    expect(measurePptxRunText(`${family}${flag}`, 10, run, width)).toBe(26);
  });

  it("justifies by the word, leaving each word to the font", () => {
    const { painted } = paint(`ab ${family} cd`, 0, 5);
    expect(painted).toEqual([
      ["ab", 0],
      [" ", 20],
      [family, 35],
      [" ", 45],
      ["cd", 60],
    ]);
  });

  // Plain Latin and Korean text is spaced as before.
  it("still spaces every letter of ordinary text", () => {
    expect(paint("a한", 2, 0).painted).toEqual([
      ["a", 0],
      ["한", 12],
    ]);
  });
});
