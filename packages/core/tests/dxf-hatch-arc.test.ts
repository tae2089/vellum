import { expect, test } from "vitest";
import { makeCircularHatchDxf } from "../../../tests/fixtures/dxf-circular-hatch-fixture.js";
import type { DxfPoint } from "../src/adapters/dxf-parser.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { parseDxfStreamWithWasm } from "../src/worker/binary-wasm-bridge.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

function readCircle(radius: number, sweep = 360, ccw = true) {
  const parsed = parseDxfDocument(makeCircularHatchDxf(radius, sweep, ccw));
  const hatch = parsed.entities.find((entity) => entity.kind === "hatch");
  if (!hatch?.loops[0]) throw new Error("Missing circular hatch");
  return { points: hatch.loops[0], warnings: parsed.warnings };
}

function chordError(points: readonly DxfPoint[], radius: number): number {
  return Math.max(
    ...points.slice(1).map((b, i) => {
      const a = points[i];
      if (!a) throw new Error("Missing chord endpoint");
      return radius - Math.hypot((a.x + b.x) / 2, (a.y + b.y) / 2);
    }),
  );
}

test("#4224 selects denser full-circle sampling as the radius grows", () => {
  const small = readCircle(10);
  const medium = readCircle(100);
  expect(small.points).toHaveLength(25);
  expect(medium.points).toHaveLength(33);
  expect(chordError(small.points, 10)).toBeLessThanOrEqual(0.5);
  expect(chordError(medium.points, 100)).toBeLessThanOrEqual(0.5);
  expect(medium.warnings).toEqual([]);
});

test.each([true, false])("#4224 meets chord tolerance for a partial arc (ccw=%s)", (ccw) => {
  const { points, warnings } = readCircle(1_000, 90, ccw);
  expect(points).toHaveLength(26);
  expect(points[0]).toEqual({ x: 1_000, y: 0 });
  expect(points.at(-1)?.x).toBeCloseTo(0, 8);
  expect(points.at(-1)?.y).toBeCloseTo(ccw ? 1_000 : -1_000);
  expect(chordError(points, 1_000)).toBeLessThanOrEqual(0.5);
  expect(warnings).toEqual([]);
});

test.each([1_000, 1e9])(
  "#4224 preserves a full circle at the segment cap (radius=%s)",
  (radius) => {
    const { points, warnings } = readCircle(radius);
    expect(points).toHaveLength(49);
    expect(points.at(-1)?.x).toBeCloseTo(points[0]?.x ?? 0, 4);
    expect(points.at(-1)?.y).toBeCloseTo(points[0]?.y ?? 0, 4);
    const error = chordError(points, radius);
    expect(error).toBeCloseTo(radius * (1 - Math.cos(Math.PI / 48)), 4);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/arc segment limit \(48\)/i);
  },
);

test("#4224 matches sampled DXF hatch geometry in real Rust WASM", async () => {
  const wasm = await loadRealVellumCoreWasm();
  for (const [radius, sweep, ccw] of [
    [10, 360, true],
    [100, 360, true],
    [1_000, 90, false],
    [1_000, 360, true],
  ] as const) {
    const rust = parseDxfStreamWithWasm(makeCircularHatchDxf(radius, sweep, ccw), wasm);
    const hatch = rust?.entities.find((entity) => entity.kind === "hatch");
    expect(hatch?.loops).toHaveLength(1);
    const loops = hatch?.loops as DxfPoint[][] | undefined;
    const actual = loops?.[0] ?? [];
    const expected = readCircle(radius, sweep, ccw).points;
    expect(actual).toHaveLength(expected.length);
    for (const [i, point] of actual.entries()) {
      expect(point.x).toBeCloseTo(expected[i]?.x ?? Number.NaN, 8);
      expect(point.y).toBeCloseTo(expected[i]?.y ?? Number.NaN, 8);
    }
  }
});
