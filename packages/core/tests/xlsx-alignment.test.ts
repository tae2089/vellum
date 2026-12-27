import { expect, it } from "vitest";
import { paintAligned } from "../src/adapters/xlsx/xlsx-alignment.js";

const ctx = { measureText: () => ({ width: 8 }) } as unknown as CanvasRenderingContext2D;
it("distributes graphemes without breaking combining marks", () => {
  const drawn: [string, number][] = [];
  paintAligned(
    ctx,
    "distributed",
    [{ text: "e\u0301한글", font: "12px sans-serif" }],
    5,
    100,
    (text, x) => drawn.push([text, x]),
  );
  expect(drawn).toEqual([
    ["e\u0301", 5],
    ["한", 51],
    ["글", 97],
  ]);
});
it("fills with complete rich sequences and keeps each style index", () => {
  const drawn: number[] = [];
  const runs = [
    { text: "A", font: "12px serif" },
    { text: "B", font: "bold 12px serif" },
  ];
  expect(paintAligned(ctx, "fill", runs, 0, 47, (_, x, i) => drawn.push(x, i))).toBe(32);
  expect(drawn).toEqual([0, 0, 8, 1, 16, 0, 24, 1]);
});
