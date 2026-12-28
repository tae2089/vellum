import { expect, test } from "vitest";
import { drawHorizontalCategoryLabels } from "../../src/adapters/office-chart-labels.js";

function labels(names: string[], height: number) {
  const drawn: Array<{ text: string; y: number }> = [];
  const ctx = {
    measureText: (s: string) => ({ width: s.length * 5 }),
    fillText(text: string, _x: number, y: number) {
      drawn.push({ text, y });
    },
  } as unknown as CanvasRenderingContext2D;
  drawHorizontalCategoryLabels(ctx, names, { x: 70, y: 0, w: 300, h: height });
  return drawn;
}

test("#3384 paints both saved lines centered in the horizontal category slot", () => {
  expect(labels(["First\nSecond", "Plain"], 100)).toEqual([
    { text: "First", y: 73 },
    { text: "Second", y: 83 },
    { text: "Plain", y: 28 },
  ]);
});

test("#3384 caps saved lines at the horizontal slot height", () => {
  expect(labels(["A\nB\nC", "D\nE\nF"], 30)).toEqual([
    { text: "A…", y: 25.5 },
    { text: "D…", y: 10.5 },
  ]);
});
