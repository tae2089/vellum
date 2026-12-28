import { describe, expect, it } from "vitest";
import { type BorderLine, drawBorderLine } from "../../src/adapters/docx/docx-page/page-borders.js";

/** The strokes of a horizontal border 100pt long: the y values each one visits. */
function strokes(style: BorderLine["style"]) {
  const out: number[][] = [];
  const ctx = {
    setLineDash: () => {},
    stroke: () => {},
    beginPath: () => out.push([]),
    moveTo: (_: number, y: number) => out.at(-1)?.push(y),
    lineTo: (_: number, y: number) => out.at(-1)?.push(y),
  } as unknown as CanvasRenderingContext2D;
  drawBorderLine(ctx, { color: "#000", sizePt: 2, style, from: [0, 10], to: [100, 10] });
  return out;
}

describe("#3428 page border shapes", () => {
  it("draws waves and triple lines", () => {
    const [wave] = strokes("wave");
    expect(new Set(wave).size).toBeGreaterThan(2);
    expect(strokes("triple")).toEqual([
      [6, 6],
      [10, 10],
      [14, 14],
    ]);
    expect(strokes("doubleWave")).toHaveLength(2);
  });

  // Single and double borders are stroked as before.
  it("keeps single and double lines straight", () => {
    expect(strokes("single")).toEqual([[10, 10]]);
    expect(strokes("double")).toEqual([
      [8, 8],
      [12, 12],
    ]);
  });
});
