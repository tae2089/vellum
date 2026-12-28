import { describe, expect, it } from "vitest";
import { parseAnchor } from "../../src/adapters/docx/docx-anchor.js";
import { floatSegments } from "../../src/adapters/docx/docx-page/float-segments.js";

const point = (tag: string, x: number, y: number) => `<wp:${tag} x="${x}" y="${y}"/>`;
const triangle = `<wp:wrapPolygon>${point("start", 10800, 0)}${point("lineTo", 21600, 21600)}${point("lineTo", 0, 21600)}${point("lineTo", 10800, 0)}</wp:wrapPolygon>`;
const anchor = (wrap: string) => parseAnchor(`<wp:anchor>${wrap}</wp:anchor>`);

describe("#3413 wrap polygon", () => {
  it("reads the polygon of a tight wrap only", () => {
    expect(
      anchor(`<wp:wrapTight wrapText="bothSides">${triangle}</wp:wrapTight>`)?.outline,
    ).toEqual([
      [0.5, 0],
      [1, 1],
      [0, 1],
      [0.5, 0],
    ]);
    expect(anchor('<wp:wrapSquare wrapText="bothSides"/>')?.outline).toBeUndefined();
  });

  it("lets text come closer where the polygon is narrow", () => {
    const rect = {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      side: "right" as const,
      outline: {
        points: [
          [50, 0],
          [100, 100],
          [0, 100],
        ] as Array<[number, number]>,
        left: 0,
        right: 0,
      },
    };
    const page = { cells: [], frameRects: [rect] } as never;
    const at = (y: number) => floatSegments(page, y, 12, 0, 400).segments[0]?.x ?? 0;
    expect(at(0)).toBeLessThan(at(80));
    expect(at(80)).toBeGreaterThan(90);
    // A square wrap has no polygon and keeps its box at every height.
    const square = { cells: [], frameRects: [{ x: 0, y: 0, width: 100, height: 100 }] } as never;
    expect(floatSegments(square, 0, 12, 0, 400).segments[0]?.x).toBe(100);
  });
});
