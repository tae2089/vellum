import { describe, expect, it } from "vitest";
import {
  DxfCadDocumentAdapter,
  extractDxfLayers,
  filterDxfByLayers,
  parseDxfDocument,
} from "../src/adapters/dxf-adapter.js";
import { resolveEntityColor } from "../src/adapters/dxf-render.js";
import { trueColorToHex } from "../src/adapters/dxf-tables.js";

function dxfPairs(pairs: readonly (readonly [number, string | number])[]): string {
  return pairs.map(([c, v]) => `${c}\n${v}`).join("\n");
}

function wrapEntities(entityPairs: readonly (readonly [number, string | number])[]): string {
  return dxfPairs([[0, "SECTION"], [2, "ENTITIES"], ...entityPairs, [0, "ENDSEC"], [0, "EOF"]]);
}

function wrapWithLayers(
  layerDefs: readonly (readonly (readonly [number, string | number])[])[],
  entityPairs: readonly (readonly [number, string | number])[],
): string {
  const tablePairs: (readonly [number, string | number])[] = [
    [0, "SECTION"],
    [2, "TABLES"],
    [0, "TABLE"],
    [2, "LAYER"],
  ];
  for (const def of layerDefs) {
    tablePairs.push([0, "LAYER"], ...def);
  }
  tablePairs.push([0, "ENDTAB"], [0, "ENDSEC"]);
  return dxfPairs([
    ...tablePairs,
    [0, "SECTION"],
    [2, "ENTITIES"],
    ...entityPairs,
    [0, "ENDSEC"],
    [0, "EOF"],
  ]);
}

function colorOf(
  entities: readonly { layer?: string; colorIndex?: number; trueColor?: number }[],
  idx: number,
  layers: Parameters<typeof resolveEntityColor>[1],
): string {
  const entity = entities[idx];
  if (!entity) throw new Error(`Missing entity at index ${idx}`);
  return resolveEntityColor(entity as Parameters<typeof resolveEntityColor>[0], layers);
}

describe("Phase 107-3 DXF truecolor, case-insensitive layers, rational SPLINE, legacy POLYLINE", () => {
  it("#1647 applies entity truecolor (code 420) over ACI (code 62) and inherits layer code 420", async () => {
    expect(trueColorToHex(16_711_680)).toBe("#ff0000");
    expect(trueColorToHex(65_280)).toBe("#00ff00");
    expect(trueColorToHex(255)).toBe("#0000ff");

    const dxf = wrapWithLayers(
      [
        [
          [2, "PROC_A"],
          [62, 5], // ACI blue
          [420, 3_329_330], // truecolor #32cd32 (limegreen)
        ],
      ],
      [
        [0, "LINE"],
        [8, "PROC_A"],
        [62, 3], // green ACI overridden by code 420 red
        [420, 16_711_680],
        [10, 0],
        [20, 0],
        [11, 20],
        [21, 0],
        [0, "LINE"],
        [8, "PROC_A"],
        [62, 256], // ByLayer inherits layer 420 truecolor
        [10, 0],
        [20, 10],
        [11, 20],
        [21, 10],
        [0, "LINE"],
        [8, "PROC_A"],
        // no entity color => inherits layer 420 truecolor
        [10, 0],
        [20, 20],
        [11, 20],
        [21, 20],
        [0, "LINE"],
        [8, "0"],
        [62, 1], // explicit ACI red without 420
        [420, 999_999_999], // out of range rejected
        [10, 0],
        [20, 30],
        [11, 20],
        [21, 30],
        [0, "SPLINE"],
        [8, "0"],
        [62, 5],
        [420, 16_744_448], // #ff8000
        [71, 1],
        [40, 0],
        [40, 0],
        [40, 1],
        [40, 1],
        [10, 0],
        [20, 0],
        [10, 10],
        [20, 5],
        [0, "TEXT"],
        [8, "0"],
        [62, 5],
        [420, 11_141_375], // #aa00ff
        [10, 0],
        [20, 40],
        [40, 4],
        [1, "TC"],
      ],
    );

    const parsed = parseDxfDocument(dxf);
    expect(parsed.layers.PROC_A?.trueColor).toBe(3_329_330);
    expect(parsed.layers.PROC_A?.colorHex).toBe("#32cd32");
    expect(parsed.entities).toHaveLength(6);
    expect(colorOf(parsed.entities, 0, parsed.layers)).toBe("#ff0000");
    expect(colorOf(parsed.entities, 1, parsed.layers)).toBe("#32cd32");
    expect(colorOf(parsed.entities, 2, parsed.layers)).toBe("#32cd32");
    expect(parsed.entities[3]?.trueColor).toBeUndefined();
    expect(colorOf(parsed.entities, 3, parsed.layers)).toBe("#dc2626");
    expect(colorOf(parsed.entities, 4, parsed.layers)).toBe("#ff8000");
    expect(colorOf(parsed.entities, 5, parsed.layers)).toBe("#aa00ff");

    // Verify INSERT ByBlock truecolor propagation
    const blockDxf = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "SYM"],
      [10, 0],
      [20, 0],
      [0, "LINE"],
      [62, 0], // ByBlock
      [10, 0],
      [20, 0],
      [11, 5],
      [21, 0],
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "SYM"],
      [420, 255], // #0000ff
      [10, 0],
      [20, 0],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);
    const blockParsed = parseDxfDocument(blockDxf);
    expect(blockParsed.entities[0]?.trueColor).toBe(255);
    expect(colorOf(blockParsed.entities, 0, blockParsed.layers)).toBe("#0000ff");

    // Verify adapter exposes layer truecolor
    const adapter = new DxfCadDocumentAdapter();
    await adapter.load(
      { bytes: new TextEncoder().encode(dxf), fileName: "tc.dxf", mimeType: "image/vnd.dxf" },
      {},
    );
    expect(adapter.getLayerInfo().PROC_A?.colorHex).toBe("#32cd32");
  });

  it("#1665 matches layer names case-insensitively for visibility, color, snap, and deduplicates layers list", async () => {
    const dxf = wrapWithLayers(
      [
        [
          [2, "WALL"],
          [62, -1], // off
        ],
        [
          [2, "DOOR"],
          [62, 3], // green
          [420, 1_000_000], // #0f4240
        ],
      ],
      [
        [0, "LINE"],
        [8, "wall"],
        [10, 0],
        [20, 0],
        [11, 50],
        [21, 0],
        [0, "LINE"],
        [8, "door"],
        [10, 0],
        [20, 20],
        [11, 50],
        [21, 20],
      ],
    );

    const adapter = new DxfCadDocumentAdapter();
    await adapter.load(
      { bytes: new TextEncoder().encode(dxf), fileName: "layers.dxf", mimeType: "image/vnd.dxf" },
      {},
    );

    // Canonical defined names only (no duplicate WALL/wall or DOOR/door)
    expect(adapter.getLayers()).toEqual(["DOOR", "WALL"]);
    expect(
      extractDxfLayers([
        { kind: "line", layer: "wall", x1: 0, y1: 0, x2: 1, y2: 1 },
        { kind: "line", layer: "WALL", x1: 0, y1: 0, x2: 1, y2: 1 },
      ]),
    ).toEqual(["wall"]);

    // Hidden WALL hides lowercase `wall` entity from both render and snap
    const visible = adapter.getVisibleEntities();
    expect(visible).toHaveLength(1);
    expect(visible[0]?.layer).toBe("door");
    expect(adapter.getSnapSegments()).toHaveLength(1);

    // Lowercase layer filter matches canonical and mixed case
    expect(filterDxfByLayers(visible, new Set(["DOOR"]))).toHaveLength(1);
    expect(filterDxfByLayers(visible, new Set(["door"]))).toHaveLength(1);
    adapter.setVisibleLayers(["WaLl"]);
    expect(adapter.getVisibleEntities()).toHaveLength(1);
    expect(adapter.getVisibleEntities()[0]?.layer).toBe("wall");

    // Color lookup is case-insensitive
    const parsed = parseDxfDocument(dxf);
    expect(colorOf(parsed.entities, 1, parsed.layers)).toBe("#0f4240");
    expect(colorOf(parsed.entities, 0, parsed.layers)).toBe("#dc2626");
  });

  it.each([
    {
      degree: 1,
      knots: [0, 0, 0.001, 1, 1],
      control: [
        [0, 0],
        [0, 100],
        [1, 0],
      ],
    },
    {
      degree: 2,
      knots: [0, 0, 0, 0.001, 0.001, 1, 1, 1],
      control: [
        [0, 0],
        [0, 20],
        [0, 100],
        [0.25, 20],
        [1, 0],
      ],
    },
    {
      degree: 1,
      knots: [0, 0, 1e-12, 1e-12],
      control: [
        [0, 0],
        [1, 100],
      ],
    },
  ])("#4091 preserves endpoints and corners at degree $degree knot boundaries", (fixture) => {
    const dxf = wrapEntities([
      [0, "SPLINE"],
      [71, fixture.degree],
      ...fixture.knots.map((knot): [number, number] => [40, knot]),
      ...fixture.control.flatMap(([x, y]): [number, number][] => [
        [10, x ?? 0],
        [20, y ?? 0],
      ]),
    ]);
    const spline = parseDxfDocument(dxf).entities[0];
    if (spline?.kind !== "lwpolyline") throw new Error("Expected tessellated SPLINE");
    expect(spline.points[0]).toEqual({ x: 0, y: 0 });
    expect(spline.points.at(-1)).toEqual({ x: 1, y: fixture.control.length === 2 ? 100 : 0 });
    const peak = { x: fixture.control.length === 2 ? 1 : 0, y: 100 };
    expect(spline.points.filter(({ x, y }) => x === peak.x && y === peak.y)).toHaveLength(1);
  });

  it("#4091 retains all degree-1 knot corners with the existing sample cap", () => {
    const controls = 530;
    const knots = [0, ...Array.from({ length: controls }, (_, i) => i ** 2), (controls - 1) ** 2];
    const dxf = wrapEntities([
      [0, "SPLINE"],
      [71, 1],
      ...knots.map((knot): [number, number] => [40, knot]),
      ...Array.from({ length: controls }, (_, i): [number, number][] => [
        [10, i],
        [20, i % 2],
      ]).flat(),
    ]);
    const { entities, warnings } = parseDxfDocument(dxf);
    const spline = entities[0];
    if (spline?.kind !== "lwpolyline") throw new Error("Expected tessellated SPLINE");
    expect(spline.points.length).toBeLessThanOrEqual(4_097);
    const points = new Set(spline.points.map(({ x, y }) => `${x},${y}`));
    for (let i = 0; i < controls; i++) expect(points.has(`${i},${i % 2}`)).toBe(true);
    expect(warnings).toContain("DXF SPLINE curve samples capped at 4096.");
  });

  it("#1649 evaluates rational NURBS SPLINE weights (code 41) for quarter-circle arc", () => {
    for (const wMid of [Math.SQRT1_2, 7071 / 10_000]) {
      const dxf = wrapEntities([
        [0, "SPLINE"],
        [70, 4], // rational
        [71, 2], // degree 2
        [40, 0],
        [40, 0],
        [40, 0],
        [40, 1],
        [40, 1],
        [40, 1],
        [10, 10],
        [20, 0],
        [41, 1],
        [10, 10],
        [20, 10],
        [41, wMid],
        [10, 0],
        [20, 10],
        [41, 1],
      ]);
      const parsed = parseDxfDocument(dxf);
      expect(parsed.entities).toHaveLength(1);
      const spline = parsed.entities[0];
      expect(spline?.kind).toBe("lwpolyline");
      if (spline?.kind !== "lwpolyline") continue;
      expect(spline.points.length).toBeGreaterThanOrEqual(16);
      let maxErr = 0;
      for (const p of spline.points) {
        const err = Math.abs(Math.hypot(p.x, p.y) - 10);
        if (err > maxErr) maxErr = err;
      }
      const tol = wMid === Math.SQRT1_2 ? 1e-6 : 1e-3;
      expect(maxErr).toBeLessThan(tol);
      expect(spline.points[0]?.x).toBeCloseTo(10, 6);
      expect(spline.points[0]?.y).toBeCloseTo(0, 6);
      expect(spline.points[spline.points.length - 1]?.x).toBeCloseTo(0, 6);
      expect(spline.points[spline.points.length - 1]?.y).toBeCloseTo(10, 6);
    }
  });

  it("#1650 skips spline-fit frame vertices and renders polygon/polyface meshes without (0,0) spikes", () => {
    const dxf = wrapEntities([
      // 1. Spline-fit POLYLINE (70=4): 3 frame vertices (70=16) + 3 curve vertices (70=8)
      [0, "POLYLINE"],
      [8, "FIT"],
      [70, 4],
      [0, "VERTEX"],
      [70, 16],
      [10, 0],
      [20, 0],
      [0, "VERTEX"],
      [70, 16],
      [10, 50],
      [20, 100],
      [0, "VERTEX"],
      [70, 16],
      [10, 100],
      [20, 0],
      [0, "VERTEX"],
      [70, 8],
      [10, 0],
      [20, 0],
      [0, "VERTEX"],
      [70, 8],
      [10, 50],
      [20, 50],
      [0, "VERTEX"],
      [70, 8],
      [10, 100],
      [20, 0],
      [0, "SEQEND"],

      // 2. 2x2 polygon mesh (70=16, 71=2, 72=2)
      [0, "POLYLINE"],
      [8, "MESH"],
      [70, 16],
      [71, 2],
      [72, 2],
      [0, "VERTEX"],
      [70, 64],
      [10, 0],
      [20, 0],
      [0, "VERTEX"],
      [70, 64],
      [10, 10],
      [20, 0],
      [0, "VERTEX"],
      [70, 64],
      [10, 0],
      [20, 10],
      [0, "VERTEX"],
      [70, 64],
      [10, 10],
      [20, 10],
      [0, "SEQEND"],

      // 3. Polyface mesh triangle offset away from origin so (0,0) spike is unmistakable
      [0, "POLYLINE"],
      [8, "FACE"],
      [70, 64],
      [0, "VERTEX"],
      [70, 192],
      [10, 100],
      [20, 100],
      [0, "VERTEX"],
      [70, 192],
      [10, 120],
      [20, 100],
      [0, "VERTEX"],
      [70, 192],
      [10, 110],
      [20, 120],
      [0, "VERTEX"],
      [70, 128],
      [10, 0],
      [20, 0],
      [71, 1],
      [72, 2],
      [73, 3],
      [0, "SEQEND"],
    ]);

    const parsed = parseDxfDocument(dxf);

    // 1. Spline-fit POLYLINE: only curve vertices (no control frame vertex at y=100)
    const fitEntities = parsed.entities.filter((e) => e.layer === "FIT");
    expect(fitEntities).toHaveLength(1);
    const fit = fitEntities[0];
    expect(fit?.kind).toBe("lwpolyline");
    if (fit?.kind === "lwpolyline") {
      expect(fit.points).toEqual([
        { x: 0, y: 0 },
        { x: 50, y: 50 },
        { x: 100, y: 0 },
      ]);
    }

    // 2. 2x2 polygon mesh: 2 rows + 2 cols, NO diagonal Z edge (10,0)->(0,10)
    const meshEntities = parsed.entities.filter((e) => e.layer === "MESH");
    expect(meshEntities).toHaveLength(4);
    for (const e of meshEntities) {
      expect(e.kind).toBe("lwpolyline");
      if (e.kind !== "lwpolyline") continue;
      expect(e.points).toHaveLength(2);
      const isDiag =
        (e.points[0]?.x === 10 &&
          e.points[0]?.y === 0 &&
          e.points[1]?.x === 0 &&
          e.points[1]?.y === 10) ||
        (e.points[0]?.x === 0 &&
          e.points[0]?.y === 10 &&
          e.points[1]?.x === 10 &&
          e.points[1]?.y === 0);
      expect(isDiag).toBe(false);
    }

    // 3. Polyface mesh triangle: 3 line edges, NONE touching placeholder (0, 0)
    const faceEntities = parsed.entities.filter((e) => e.layer === "FACE");
    expect(faceEntities).toHaveLength(3);
    for (const e of faceEntities) {
      expect(e.kind).toBe("line");
      if (e.kind !== "line") continue;
      expect(e.x1).toBeGreaterThanOrEqual(100);
      expect(e.y1).toBeGreaterThanOrEqual(100);
      expect(e.x2).toBeGreaterThanOrEqual(100);
      expect(e.y2).toBeGreaterThanOrEqual(100);
    }
  });

  it("#1650 warns on invalid polygon mesh dimensions and empty polyface mesh", () => {
    const dxf = wrapEntities([
      [0, "POLYLINE"],
      [70, 16], // polygon mesh without valid M/N counts
      [0, "VERTEX"],
      [70, 64],
      [10, 0],
      [20, 0],
      [0, "SEQEND"],
      [0, "POLYLINE"],
      [70, 64], // polyface mesh with coord vertices but no face records
      [0, "VERTEX"],
      [70, 192],
      [10, 10],
      [20, 10],
      [0, "SEQEND"],
    ]);
    const parsed = parseDxfDocument(dxf);
    expect(parsed.entities).toHaveLength(0);
    expect(parsed.warnings.some((w) => /polygon mesh/i.test(w))).toBe(true);
    expect(parsed.warnings.some((w) => /polyface mesh/i.test(w))).toBe(true);
  });
});
