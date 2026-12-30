import { describe, expect, it } from "vitest";
import { makePatternHatchDxf } from "../../../tests/fixtures/dxf-pattern-hatch-fixture.js";
import { hasUnsupportedDxfWasmFeatures } from "../src/adapters/binary-wasm-parity.js";
import { MAX_DXF_HATCH_FILL_LINES } from "../src/adapters/dxf-hatch-fill.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import {
  type BinaryWasmExports,
  parseDxfStreamWithWasm,
} from "../src/worker/binary-wasm-bridge.js";
import { loadRealVellumCoreWasm } from "./xlsx-wasm-parity/load-wasm.js";

describe("DXF patterned hatch spacing (#4225)", () => {
  it.each([0.01, 1, 10, 150])("matches real Rust fallback preview at extent %s", async (size) => {
    const dxf = makePatternHatchDxf(size);
    const ts = parseDxfDocument(dxf);
    const wasm = (await loadRealVellumCoreWasm()) as unknown as BinaryWasmExports;
    const native = parseDxfStreamWithWasm(dxf, wasm);
    const expected = native?.entities.filter((entity) => entity.kind === "line") ?? [];
    const actual = ts.entities.filter((entity) => entity.kind === "line");
    expect(ts.warnings).toEqual([]);
    expect(expected.length).toBeGreaterThan(0);
    expect(actual).toHaveLength(expected.length);
    for (const [index, line] of actual.entries()) {
      const coords = expected[index];
      for (const key of ["x1", "y1", "x2", "y2"] as const) {
        expect(line[key]).toBeCloseTo(Number(coords?.[key]), 9);
      }
    }
    expect(ts.entities.filter((entity) => entity.kind === "lwpolyline")).toHaveLength(1);
  });

  it("uses declared drawing-unit spacing and base point for each family, and clips holes", () => {
    const parsed = parseDxfDocument(
      makePatternHatchDxf(1, {
        hole: true,
        scale: 25.4,
        pattern: [
          { angle: 0, base: [10, 0.125], offset: [5, 0.25] },
          { angle: 90, base: [0.125, 10], offset: [-0.25, 5] },
        ],
      }),
    );
    const lines = parsed.entities.filter((entity) => entity.kind === "line");
    const horizontal = lines.filter((line) => Math.abs(line.y1 - line.y2) < 1e-12);
    const vertical = lines.filter((line) => Math.abs(line.x1 - line.x2) < 1e-12);
    const rounded = (value: number) => Number(value.toFixed(6));
    expect(horizontal.map(({ y1 }) => rounded(y1))).toEqual([
      0.125, 0.375, 0.375, 0.625, 0.625, 0.875,
    ]);
    expect(vertical.map(({ x1 }) => rounded(x1)).sort()).toEqual([
      0.125, 0.375, 0.375, 0.625, 0.625, 0.875,
    ]);
    expect(
      lines.every(({ x1, x2, y1, y2 }) => {
        const x = (x1 + x2) / 2;
        const y = (y1 + y2) / 2;
        return x <= 0.25 || x >= 0.75 || y <= 0.25 || y >= 0.75;
      }),
    ).toBe(true);
    expect(parsed.warnings).toEqual([]);
  });

  it("routes explicit pattern data to TypeScript and reports the preview's dash limitation", () => {
    const dxf = makePatternHatchDxf(1, {
      pattern: [{ angle: 0, base: [0, 0.125], offset: [0, 0.25], dashes: [0.1, -0.1] }],
    });
    expect(hasUnsupportedDxfWasmFeatures(dxf)).toBe(true);
    expect(hasUnsupportedDxfWasmFeatures(makePatternHatchDxf(1))).toBe(false);
    const parsed = parseDxfDocument(dxf);
    expect(parsed.entities.filter((entity) => entity.kind === "line")).toHaveLength(4);
    expect(parsed.warnings).toEqual(["DXF hatch dash patterns are shown as continuous lines."]);
  });

  it("caps all pattern families together without stretching their spacing", () => {
    const parsed = parseDxfDocument(
      makePatternHatchDxf(1, {
        pattern: [
          { angle: 0, base: [0, 0.0001], offset: [0, 0.0003] },
          { angle: 90, base: [0.0001, 0], offset: [0.0003, 0] },
        ],
      }),
    );
    const lines = parsed.entities.filter((entity) => entity.kind === "line");
    expect(lines).toHaveLength(MAX_DXF_HATCH_FILL_LINES);
    expect(lines[1]?.y1).toBeCloseTo(0.0004, 10);
    expect(lines.some(({ x1, x2 }) => Math.abs(x1 - x2) < 1e-10)).toBe(true);
    expect(parsed.warnings).toContain("DXF hatch fill line limit (4096) reached; fill truncated.");
  });
});
