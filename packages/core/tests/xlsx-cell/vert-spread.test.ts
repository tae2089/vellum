import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import { layoutXlsxCellText } from "../../src/adapters/xlsx/xlsx-text-layout.js";

/** Line middles of a wrapped cell in a 100pt high box, 6px a character. */
function lineYs(vertical: string, value: string, height = 100) {
  const styles = parseXlsxStyles(
    `<styleSheet><cellXfs><xf><alignment vertical="${vertical}" wrapText="1"/></xf></cellXfs></styleSheet>`,
  );
  const body = `<is><t>${value}</t></is>`;
  const cell = parseXlsxCellBlock('r="A1" t="inlineStr"', body, 0, 0, [], styles, false, new Map());
  const box = { x: 0, y: 0, w: 90, h: height };
  return layoutXlsxCellText(cell, box, box, (t) => t.length * 6, "serif").lines.map((l) => l.y);
}

const THREE = "aaaaaaaaa bbbbbbbbb ccccccccc";

describe("#2925 vertical distributed and justify", () => {
  it.each(["distributed", "justify"])("spreads the lines of %s from top to bottom", (vertical) => {
    const [first, middle, last] = lineYs(vertical, THREE);
    expect(first).toBe(lineYs("top", THREE)[0]);
    expect(last).toBeCloseTo(100 - first, 5);
    expect(middle).toBeCloseTo(50, 5);
  });
  it("centres a single distributed line and keeps a justified one at the top", () => {
    expect(lineYs("distributed", "a")).toEqual(lineYs("center", "a"));
    expect(lineYs("justify", "a")).toEqual(lineYs("top", "a"));
  });
  it("never overlaps lines that do not fit", () => {
    expect(lineYs("distributed", THREE, 20)).toEqual(lineYs("top", THREE, 20));
  });
});
