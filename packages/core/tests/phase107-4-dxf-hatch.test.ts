import { describe, expect, it, vi } from "vitest";
import { DxfCadDocumentAdapter } from "../src/adapters/dxf-adapter.js";
import {
  MAX_DXF_HATCH_COORD,
  MAX_DXF_HATCH_FILL_ITERATIONS,
  MAX_DXF_HATCH_FILL_LINES,
  scanHatchFillLines,
} from "../src/adapters/dxf-hatch.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";

function wrapEntities(pairs: readonly [number, string | number][]): string {
  const lines = ["0", "SECTION", "2", "ENTITIES"];
  for (const [c, v] of pairs) {
    lines.push(String(c), String(v));
  }
  lines.push("0", "ENDSEC", "0", "EOF");
  return lines.join("\n");
}

function buildSemicircleHatch(ccwFlag: 0 | 1, startDeg: number, endDeg: number): string {
  return wrapEntities([
    [0, "HATCH"],
    [8, "FILL"],
    [62, 1],
    [92, 1],
    [72, 1],
    [10, -10],
    [20, 0],
    [11, 10],
    [21, 0],
    [72, 2],
    [10, 0],
    [20, 0],
    [40, 10],
    [50, startDeg],
    [51, endDeg],
    [73, ccwFlag],
    [98, 1],
    [10, 0],
    [20, 5],
  ]);
}

function buildSolidRectWithHoleDxf(solidFlag: 0 | 1 | null, patternName: string): string {
  const pairs: [number, string | number][] = [
    [0, "HATCH"],
    [8, "WALL"],
    [62, 1],
    [2, patternName],
  ];
  if (solidFlag !== null) pairs.push([70, solidFlag]);
  pairs.push(
    [92, 3],
    [93, 4],
    [10, 0],
    [20, 0],
    [10, 100],
    [20, 0],
    [10, 100],
    [20, 100],
    [10, 0],
    [20, 100],
    [92, 18],
    [93, 4],
    [10, 30],
    [20, 30],
    [10, 70],
    [20, 30],
    [10, 70],
    [20, 70],
    [10, 30],
    [20, 70],
    [98, 1],
    [10, 10],
    [20, 10],
  );
  return wrapEntities(pairs);
}

describe("Phase 107-4 — DXF hatch CW arc, SOLID fill, and bounds caps", () => {
  it("#1651 samples clockwise hatch arcs (73=0) identically to CCW (73=1)", () => {
    const cwParsed = parseDxfDocument(buildSemicircleHatch(0, 180, 360));
    const ccwParsed = parseDxfDocument(buildSemicircleHatch(1, 0, 180));

    const cwLoop = cwParsed.entities.find((e) => e.kind === "lwpolyline");
    const ccwLoop = ccwParsed.entities.find((e) => e.kind === "lwpolyline");
    expect(cwLoop?.kind).toBe("lwpolyline");
    expect(ccwLoop?.kind).toBe("lwpolyline");
    if (cwLoop?.kind !== "lwpolyline" || ccwLoop?.kind !== "lwpolyline") return;

    const cwYs = cwLoop.points.map((p) => p.y);
    const ccwYs = ccwLoop.points.map((p) => p.y);
    expect(Math.min(...cwYs)).toBeCloseTo(0, 6);
    expect(Math.max(...cwYs)).toBeCloseTo(10, 6);
    expect(Math.min(...ccwYs)).toBeCloseTo(0, 6);
    expect(Math.max(...ccwYs)).toBeCloseTo(10, 6);

    // Compare arc points (skipping the initial straight-line vertex)
    const cwArc = cwLoop.points.slice(1);
    const ccwArcReversed = [...ccwLoop.points.slice(1)].reverse();
    expect(cwArc.length).toBe(ccwArcReversed.length);
    for (let i = 0; i < cwArc.length; i++) {
      expect(cwArc[i]?.x).toBeCloseTo(ccwArcReversed[i]?.x ?? 999, 6);
      expect(cwArc[i]?.y).toBeCloseTo(ccwArcReversed[i]?.y ?? 999, 6);
    }

    // Both produce fill lines strictly in the upper half (y >= 0)
    const cwLines = cwParsed.entities.filter((e) => e.kind === "line");
    expect(cwLines.length).toBeGreaterThan(0);
    for (const l of cwLines) {
      if (l.kind !== "line") continue;
      expect(Math.min(l.y1, l.y2)).toBeGreaterThanOrEqual(-1e-6);
      expect(Math.max(l.y1, l.y2)).toBeLessThanOrEqual(10 + 1e-6);
    }
  });

  it("#1651 resets CW flag after arc edge so subsequent arcs default to CCW", () => {
    const dxf = wrapEntities([
      [0, "HATCH"],
      [92, 1],
      [72, 2],
      [10, 0],
      [20, 0],
      [40, 10],
      [50, 180],
      [51, 360],
      [73, 0],
      [72, 2],
      [10, 30],
      [20, 0],
      [40, 10],
      [50, 0],
      [51, 180],
    ]);
    const parsed = parseDxfDocument(dxf);
    const loop = parsed.entities.find((e) => e.kind === "lwpolyline");
    expect(loop?.kind).toBe("lwpolyline");
    if (loop?.kind !== "lwpolyline") return;
    expect(Math.min(...loop.points.map((p) => p.y))).toBeCloseTo(0, 6);
    expect(Math.max(...loop.points.map((p) => p.y))).toBeCloseTo(10, 6);
  });

  it("#1652 distinguishes SOLID hatch from pattern hatch and preserves holes with even-odd fill", async () => {
    const solidParsed = parseDxfDocument(buildSolidRectWithHoleDxf(1, "SOLID"));
    const solidHatches = solidParsed.entities.filter((e) => e.kind === "hatch");
    const solidLines = solidParsed.entities.filter((e) => e.kind === "line");
    expect(solidHatches).toHaveLength(1);
    expect(solidLines).toHaveLength(0);
    if (solidHatches[0]?.kind === "hatch") {
      expect(solidHatches[0].solid).toBe(true);
      expect(solidHatches[0].loops).toHaveLength(2);
    }

    // Also solid when code 70=1 alone or pattern SOLID with no code 70
    expect(
      parseDxfDocument(buildSolidRectWithHoleDxf(1, "ANSI31")).entities.filter(
        (e) => e.kind === "hatch",
      ),
    ).toHaveLength(1);
    expect(
      parseDxfDocument(buildSolidRectWithHoleDxf(null, "SOLID")).entities.filter(
        (e) => e.kind === "hatch",
      ),
    ).toHaveLength(1);

    // Pattern hatch (70=0) emits diagonal lines and no solid hatch
    const patternParsed = parseDxfDocument(buildSolidRectWithHoleDxf(0, "ANSI31"));
    expect(patternParsed.entities.filter((e) => e.kind === "hatch")).toHaveLength(0);
    expect(patternParsed.entities.filter((e) => e.kind === "line").length).toBeGreaterThan(2);

    // Verify DxfCadDocumentAdapter calls ctx.fill("evenodd") for SOLID and not for pattern
    const fillSpy = vi.fn();
    const mockCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: fillSpy,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;
    const mockCanvas = {
      width: 800,
      height: 600,
      style: { width: "", height: "" },
      getContext: () => mockCtx,
    } as unknown as HTMLCanvasElement;

    const solidAdapter = new DxfCadDocumentAdapter();
    await solidAdapter.load(
      {
        bytes: new TextEncoder().encode(buildSolidRectWithHoleDxf(1, "SOLID")),
        fileName: "solid.dxf",
        mimeType: "image/vnd.dxf",
      },
      {},
    );
    await solidAdapter.renderPage(0, mockCanvas, { scale: 1, devicePixelRatio: 1 });
    expect(fillSpy).toHaveBeenCalledTimes(1);
    expect(fillSpy).toHaveBeenCalledWith("evenodd");

    fillSpy.mockClear();
    const patternAdapter = new DxfCadDocumentAdapter();
    await patternAdapter.load(
      {
        bytes: new TextEncoder().encode(buildSolidRectWithHoleDxf(0, "ANSI31")),
        fileName: "pattern.dxf",
        mimeType: "image/vnd.dxf",
      },
      {},
    );
    await patternAdapter.renderPage(0, mockCanvas, { scale: 1, devicePixelRatio: 1 });
    expect(fillSpy).not.toHaveBeenCalled();
  });

  it("#1512 skips hatch fill with warning for out-of-bounds coords and enforces iteration cap", () => {
    expect(MAX_DXF_HATCH_COORD).toBe(1e9);
    expect(MAX_DXF_HATCH_FILL_ITERATIONS).toBe(8192);
    expect(MAX_DXF_HATCH_FILL_LINES).toBe(4096);

    // Out-of-bounds pattern hatch
    const hugePattern = wrapEntities([
      [0, "HATCH"],
      [92, 2],
      [93, 4],
      [10, 1e18],
      [20, 1e18],
      [10, 1e18 + 10],
      [20, 1e18],
      [10, 1e18 + 10],
      [20, 1e18 + 10],
      [10, 1e18],
      [20, 1e18 + 10],
    ]);
    const parsedHuge = parseDxfDocument(hugePattern);
    expect(parsedHuge.entities.filter((e) => e.kind === "line")).toHaveLength(0);
    expect(parsedHuge.warnings).toContain(
      "DXF hatch coordinates exceed supported limit (1e9); fill skipped.",
    );

    // Out-of-bounds solid hatch
    const hugeSolid = wrapEntities([
      [0, "HATCH"],
      [2, "SOLID"],
      [70, 1],
      [92, 2],
      [93, 4],
      [10, 0],
      [20, 0],
      [10, 2e9],
      [20, 0],
      [10, 2e9],
      [20, 10],
      [10, 0],
      [20, 10],
    ]);
    const parsedHugeSolid = parseDxfDocument(hugeSolid);
    expect(parsedHugeSolid.entities.filter((e) => e.kind === "hatch")).toHaveLength(0);
    expect(parsedHugeSolid.warnings).toContain(
      "DXF hatch coordinates exceed supported limit (1e9); fill skipped.",
    );

    // Out-of-bounds arc edge
    const hugeArc = wrapEntities([
      [0, "HATCH"],
      [92, 1],
      [72, 2],
      [10, 5e9],
      [20, 0],
      [40, 10],
      [50, 0],
      [51, 180],
    ]);
    const parsedHugeArc = parseDxfDocument(hugeArc);
    expect(parsedHugeArc.warnings).toContain(
      "DXF hatch coordinates exceed supported limit (1e9); fill skipped.",
    );

    // Direct iteration cap check on scanHatchFillLines
    const iterWarnings: string[] = [];
    const capped = scanHatchFillLines(
      [],
      { minX: 0, maxX: 100, minY: 0, maxY: 10_000 },
      1,
      1,
      0,
      { layer: "0" },
      iterWarnings,
    );
    expect(capped).toHaveLength(0);
    expect(iterWarnings).toContain(
      "DXF hatch fill iteration limit (8192) reached; fill truncated.",
    );

    // Non-advancing float y + step === y guard terminates immediately
    const stallWarnings: string[] = [];
    const stalled = scanHatchFillLines(
      [],
      { minX: 0, maxX: 10, minY: 1e18, maxY: 1e18 + 1000 },
      1,
      1,
      0,
      { layer: "0" },
      stallWarnings,
    );
    expect(stalled).toHaveLength(0);
    expect(stallWarnings).toHaveLength(0);
  });
});
