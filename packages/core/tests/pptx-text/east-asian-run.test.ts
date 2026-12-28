import { describe, expect, it } from "vitest";
import { drawEastAsianRun } from "../../src/adapters/pptx/pptx-text/east-asian-run.js";
import type { PptxPositionedRun } from "../../src/adapters/pptx/pptx-text-layout.js";

describe("PPTX upright East Asian runs for any painter #2821", () => {
  it("turns each East Asian character back and leaves the painting to the caller", () => {
    const painted: Array<[string, number]> = [];
    let turns = 0;
    const ctx = {
      font: "",
      save() {},
      restore() {},
      translate() {},
      rotate: () => {
        turns += 1;
      },
      measureText: () => ({ width: 10 }),
    } as unknown as CanvasRenderingContext2D;
    const run = { text: "A가B", fontSize: 10, bold: false, color: "#000000", x: 0, width: 30 };
    const width = drawEastAsianRun(ctx, run as PptxPositionedRun, 5, 20, "serif", 0, (...args) => {
      painted.push([args[1].text, args[2]]);
      return 10;
    });
    expect(painted).toEqual([
      ["A", 5],
      ["가", 15],
      ["B", 25],
    ]);
    expect([width, turns]).toEqual([30, 1]);
  });
});
