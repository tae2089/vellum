import { expect, test } from "vitest";
import type { LayoutLine } from "../../src/adapters/docx/docx-layout-types.js";
import { drawRunTextAndMarks } from "../../src/adapters/docx/docx-run-draw.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

test("#2491 paints a scaled glow using the glyph before drawing its outline normally", () => {
  const operations: [string, number, string][] = [];
  const fake = {
    shadowColor: "transparent",
    shadowBlur: 0,
    strokeStyle: "",
    stack: ["transparent", 0] as [string, number],
    getTransform: () => ({ a: 2, b: 0, c: 0, d: 2 }),
    save() {
      this.stack = [this.shadowColor, this.shadowBlur];
    },
    restore() {
      [this.shadowColor, this.shadowBlur] = this.stack;
    },
    strokeText() {
      operations.push([this.shadowColor, this.shadowBlur, this.strokeStyle]);
    },
  };
  const run: LayoutLine["runs"][number] = {
    text: "Outline",
    x: 0,
    width: 50,
    style: {
      ...DEFAULT_RUN_STYLE,
      outline: true,
      color: "#000000",
      textFillColor: "#db1020",
      glow: { color: "#00c000", radiusPt: 4 },
    },
  };
  drawRunTextAndMarks(fake as unknown as CanvasRenderingContext2D, run, 0, 12, 11, false);
  expect(operations).toEqual([
    ["#00c000", 8, "#db1020"],
    ["transparent", 0, "#db1020"],
  ]);
});

test("#3720 uses the run's gradient ahead of a flat fill and preserves its stops", () => {
  const stops: Array<[number, string]> = [];
  const gradient = {
    addColorStop(at: number, color: string) {
      stops.push([at, color]);
    },
  };
  const fake = {
    fillStyle: undefined as unknown,
    fillText() {
      expect(this.fillStyle).toBe(gradient);
    },
    createLinearGradient(x0: number, _y0: number, x1: number) {
      expect([x0, x1]).toEqual([30, 80]);
      return gradient;
    },
  };
  const run: LayoutLine["runs"][number] = {
    text: "Gradient",
    x: 0,
    width: 50,
    style: {
      ...DEFAULT_RUN_STYLE,
      textFillColor: "#123456",
      textGradient: {
        angle: 0,
        stops: [
          { at: 0, color: "#ff0000" },
          { at: 1, color: "#0000ff80" },
        ],
      },
    },
  };
  drawRunTextAndMarks(fake as unknown as CanvasRenderingContext2D, run, 30, 20, 11, true);
  expect(stops).toEqual([
    [0, "#ff0000"],
    [1, "#0000ff80"],
  ]);
});
