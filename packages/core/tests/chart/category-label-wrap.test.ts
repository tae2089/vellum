import { expect, test, vi } from "vitest";
import { wrapLabelTwoLines } from "../../src/adapters/office-chart-format.js";
import { planCategoryLabelLayout } from "../../src/adapters/office-chart-labels.js";

function measured(width: (text: string) => number): CanvasRenderingContext2D {
  return { measureText: (text: string) => ({ width: width(text) }) } as CanvasRenderingContext2D;
}

const monospace = measured((text) => text.length);

test("#4105 considers later word boundaries without cutting a word", () => {
  expect(wrapLabelTwoLines("A BBBB CCC", 6, 1, monospace)).toEqual(["A BBBB", "CCC"]);
  expect(wrapLabelTwoLines("A BBBB\tCCC", 6, 1, monospace)).toEqual(["A BBBB", "CCC"]);
  expect(wrapLabelTwoLines("ABCD EF", 4, 1, monospace)).toEqual(["ABCD", "EF"]);
  expect(wrapLabelTwoLines("ABC", 4, 1, monospace)).toBeNull();
});

test("#4105 fallback uses measured widths and grapheme boundaries", () => {
  const proportional = measured((text) =>
    [...text].reduce((sum, ch) => sum + (ch === "W" ? 3 : 1), 0),
  );
  expect(wrapLabelTwoLines("WWii", 5, 1, proportional)).toEqual(["W", "Wii"]);

  const accents = measured((text) => text.replace(/\p{Mark}/gu, "").length);
  const accentPair = wrapLabelTwoLines("Ae\u0301B", 2, 1, accents);
  expect(accentPair?.join("")).toBe("Ae\u0301B");
  expect(accentPair?.[1]).not.toMatch(/^\p{Mark}/u);
});

test("#4105 measures long labels in logarithmically many calls and rejects an impossible fit", () => {
  const width = vi.fn((text: string) => text.length);
  const text = "W".repeat(16_384);
  expect(wrapLabelTwoLines(text, 30, 1, measured(width))).toBeNull();
  expect(width.mock.calls.length).toBeLessThanOrEqual(1 + 2 * Math.ceil(Math.log2(text.length)));
});

test("#4105 category layout uses the later break at the measured line width", () => {
  const ctx = measured((text) => text.length * 6);
  const layout = planCategoryLabelLayout(["A BBBB CCC", "North"], 80, undefined, false, ctx);
  expect(layout.mode).toBe("wrapped");
  expect(layout.wrappedLines).toEqual([["A BBBB", "CCC"], null]);
});
