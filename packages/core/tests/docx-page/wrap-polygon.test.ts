import { describe, expect, it } from "vitest";
import { parseAnchor } from "../../src/adapters/docx/docx-anchor.js";
import { boxObstacles, floatSegments } from "../../src/adapters/docx/docx-page/float-segments.js";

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

describe("#3725 hollow of a through wrap", () => {
  // A U shape 300 wide: arms at 0–60 and 240–300, hollow between them.
  const points: Array<[number, number]> = [
    [0, 0],
    [60, 0],
    [60, 80],
    [240, 80],
    [240, 0],
    [300, 0],
    [300, 100],
    [0, 100],
  ];
  const segments = (through: boolean, y: number) => {
    const rect = {
      x: 0,
      y: 0,
      width: 300,
      height: 100,
      side: "bothSides" as const,
      outline: { points, left: 0, right: 0, through },
    };
    return floatSegments({ cells: [], frameRects: [rect] } as never, y, 12, 0, 300).segments;
  };

  it("lets text into the hollow, a tight wrap does not", () => {
    expect(segments(true, 10)).toEqual([{ x: 60, width: 180 }]);
    expect(segments(false, 10)).toEqual([]);
    // Below the hollow the shape is solid.
    expect(segments(true, 85)).toEqual([]);
  });

  it("reads which wrap it is", () => {
    expect(
      anchor(`<wp:wrapThrough wrapText="bothSides">${triangle}</wp:wrapThrough>`)?.through,
    ).toBe(true);
    expect(
      anchor(`<wp:wrapTight wrapText="bothSides">${triangle}</wp:wrapTight>`)?.through,
    ).toBeUndefined();
  });
});

describe("#3725 full-width outline", () => {
  it("is not an obstacle for the paragraph as a whole", () => {
    const outline = { points: [], left: 0, right: 0 };
    const rect = { x: 0, y: 0, width: 300, height: 100 };
    const page = { cells: [], frameRects: [rect, { ...rect, outline }] } as never;
    expect(boxObstacles(page).frameRects).toEqual([rect]);
  });
});
