import { describe, expect, it } from "vitest";
import {
  computeSegmentIntersection,
  extractDxfSnapSegments,
  type MeasurementSegment,
  parseDxfDocument,
  snapPointToSegments,
} from "../src/index.js";

describe("Phase 32.5 — CAD snap measurement & DXF SPLINE/HATCH/LEADER", () => {
  const crossSegments: MeasurementSegment[] = [
    { a: { x: 0, y: 50 }, b: { x: 100, y: 50 } },
    { a: { x: 50, y: 0 }, b: { x: 50, y: 100 } },
    { a: { x: 120, y: 10 }, b: { x: 200, y: 10 } },
  ];

  it("snaps to endpoints, midpoints, and segment intersections within tolerance", () => {
    const s0 = crossSegments[0];
    const s1 = crossSegments[1];
    expect(s0 && s1 ? computeSegmentIntersection(s0, s1) : null).toEqual({ x: 50, y: 50 });

    const endSnap = snapPointToSegments({ x: 3, y: 48 }, crossSegments, { tolerancePx: 12 });
    expect(endSnap?.kind).toBe("endpoint");
    expect(endSnap?.x).toBe(0);
    expect(endSnap?.y).toBe(50);

    const midSnap = snapPointToSegments({ x: 162, y: 14 }, crossSegments, { tolerancePx: 12 });
    expect(midSnap?.kind).toBe("midpoint");
    expect(midSnap?.x).toBe(160);
    expect(midSnap?.y).toBe(10);

    // Intersection beats midpoint when both sit at (50, 50)
    const intSnap = snapPointToSegments({ x: 51, y: 51 }, crossSegments, { tolerancePx: 12 });
    expect(intSnap?.kind).toBe("intersection");
    expect(intSnap?.x).toBe(50);
    expect(intSnap?.y).toBe(50);

    expect(snapPointToSegments({ x: 300, y: 300 }, crossSegments, { tolerancePx: 12 })).toBeNull();
  });

  it("parses DXF SPLINE (De Boor B-spline), LEADER with arrowhead, and HATCH fill lines", () => {
    const dxf = [
      "0",
      "SECTION",
      "2",
      "ENTITIES",
      "0",
      "SPLINE",
      "8",
      "CURVES",
      "70",
      "0",
      "71",
      "3",
      "40",
      "0",
      "40",
      "0",
      "40",
      "0",
      "40",
      "0",
      "40",
      "1",
      "40",
      "1",
      "40",
      "1",
      "40",
      "1",
      "10",
      "0",
      "20",
      "0",
      "10",
      "20",
      "20",
      "80",
      "10",
      "60",
      "20",
      "80",
      "10",
      "80",
      "20",
      "0",
      "0",
      "LEADER",
      "8",
      "ANNOT",
      "71",
      "1",
      "10",
      "10",
      "20",
      "10",
      "10",
      "50",
      "20",
      "40",
      "10",
      "90",
      "20",
      "40",
      "0",
      "HATCH",
      "8",
      "FILL",
      "52",
      "45",
      "41",
      "2",
      "92",
      "2",
      "10",
      "100",
      "20",
      "0",
      "10",
      "160",
      "20",
      "0",
      "10",
      "160",
      "20",
      "60",
      "10",
      "100",
      "20",
      "60",
      "0",
      "ENDSEC",
      "0",
      "EOF",
    ].join("\n");

    const parsed = parseDxfDocument(dxf);
    expect(parsed.unsupportedEntities).toEqual({});
    const spline = parsed.entities.find((e) => e.kind === "lwpolyline" && e.layer === "CURVES");
    expect(spline && spline.kind === "lwpolyline" ? spline.points.length : 0).toBeGreaterThan(10);

    const leaderLines = parsed.entities.filter((e) => e.kind === "line" && e.layer === "ANNOT");
    expect(leaderLines.length).toBe(2);

    const hatchLines = parsed.entities.filter((e) => e.kind === "line" && e.layer === "FILL");
    expect(hatchLines.length).toBeGreaterThan(2);

    const snapSegs = extractDxfSnapSegments(parsed.entities);
    expect(snapSegs.length).toBeGreaterThan(20);
  });
});

it("scales the screen-distance bias without changing the units returned to core callers", () => {
  const segments = [{ a: { x: 0, y: 0 }, b: { x: 8, y: 0 } }];
  const cursor = { x: 3, y: 0 };
  expect(snapPointToSegments(cursor, segments)).toMatchObject({ kind: "midpoint", distance: 1 });
  expect(snapPointToSegments(cursor, segments, { pixelsPerUnit: 0.5 })).toMatchObject({
    kind: "endpoint",
    distance: 3,
  });
  expect(snapPointToSegments(cursor, segments, { pixelsPerUnit: 2, tolerancePx: 1 })).toBeNull();
});

it.each([1e-7, 1, 1e9])("#4264 compares closed segment endpoints at length %s", (length) => {
  const gap = length * 5e-10;
  for (const rotate of [false, true]) {
    const point = (x: number, y: number) => (rotate ? { x: -y + 0, y: x } : { x, y });
    const segment = { a: point(0, 0), b: point(length, 0) };
    const reverse = { a: segment.b, b: segment.a };
    const crossing = (x: number) => ({ a: point(x, 1), b: point(x, -1) });
    for (const current of [segment, reverse]) {
      expect(computeSegmentIntersection(current, crossing(length + gap))).toBeNull();
      expect(computeSegmentIntersection(crossing(-gap), current)).toBeNull();
      expect(computeSegmentIntersection(current, crossing(length))).toEqual(point(length, 0));
      expect(computeSegmentIntersection(crossing(length / 2), current)).toEqual(
        point(length / 2, 0),
      );
    }
  }
});
