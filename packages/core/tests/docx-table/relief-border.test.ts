import { describe, expect, it } from "vitest";
import { borderStrokes } from "../../src/adapters/docx/docx-table/border-lines.js";
import { parseRawTableBorders } from "../../src/adapters/docx/docx-table-borders.js";

const LIGHT = "#9f9f9f";
const DARK = "#000000";
/** Stroke colours, outermost first, of one edge of a box from (0,0) to (10,10). */
const edge = (val: string, side: "top" | "left" | "bottom" | "right", up = false) => {
  const style = parseRawTableBorders(`<w:top w:val="${val}" w:sz="24" w:color="000000"/>`)?.top;
  const y = (value: number) => (up ? 10 - value : value);
  const path = {
    top: [[0, y(0)], [10, y(0)], 1],
    bottom: [[0, y(10)], [10, y(10)], -1],
    left: [[0, y(0)], [0, y(10)], -1],
    right: [[10, y(0)], [10, y(10)], 1],
  }[side] as [[number, number], [number, number], 1 | -1];
  const inward = up ? ((path[2] * -1) as 1 | -1) : path[2];
  if (!style) return [];
  return borderStrokes(style, path[0], path[1], inward, up).map((stroke) => stroke.color);
};

describe("DOCX raised and sunken table borders (#3449)", () => {
  it("shade the top and left edges against the bottom and right ones", () => {
    for (const up of [false, true]) {
      expect(edge("outset", "top", up)).toEqual([LIGHT]);
      expect(edge("outset", "left", up)).toEqual([LIGHT]);
      expect(edge("outset", "bottom", up)).toEqual([DARK]);
      expect(edge("outset", "right", up)).toEqual([DARK]);
      expect(edge("inset", "top", up)).toEqual([DARK]);
    }
  });

  it("draw emboss and engrave as a ridge of two shades", () => {
    expect(edge("threeDEmboss", "top")).toEqual([LIGHT, DARK]);
    expect(edge("threeDEmboss", "bottom")).toEqual([LIGHT, DARK].reverse());
    expect(edge("threeDEngrave", "top")).toEqual([DARK, LIGHT]);
  });

  it("leave ordinary borders in their own colour", () => {
    expect(edge("single", "top")).toEqual([undefined]);
    expect(edge("double", "bottom")).toEqual([undefined, undefined]);
  });
});
