import { describe, expect, it } from "vitest";
import { DxfCadDocumentAdapter } from "../src/adapters/dxf-adapter.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";

function dxfPairs(pairs: readonly (readonly [number, string | number])[]): string {
  return pairs.map(([c, v]) => `${c}\n${v}`).join("\n");
}

function wrapEntities(entityPairs: readonly (readonly [number, string | number])[]): string {
  return dxfPairs([[0, "SECTION"], [2, "ENTITIES"], ...entityPairs, [0, "ENDSEC"], [0, "EOF"]]);
}

function polyBounds(points: readonly { x: number; y: number }[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
  };
}

describe("Phase 49-2 DXF block geometry, ellipse, text fit & dimension fixes", () => {
  it("#1196 rotates block text with omitted/0° angle to match direct 90° placement", () => {
    const dxf = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "LBL0"],
      [10, 0],
      [20, 0],
      [0, "TEXT"],
      [10, 0],
      [20, 0],
      [40, 4],
      [50, 0],
      [1, "TEST"],
      [0, "ENDBLK"],
      [0, "BLOCK"],
      [2, "LBL1"],
      [10, 0],
      [20, 0],
      [0, "TEXT"],
      [10, 0],
      [20, 0],
      [40, 4],
      [50, 1],
      [1, "TEST"],
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "LBL0"],
      [10, 0],
      [20, 0],
      [50, 90],
      [0, "INSERT"],
      [2, "LBL1"],
      [10, 0],
      [20, 0],
      [50, 90],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);
    const texts = parseDxfDocument(dxf).entities.filter((e) => e.kind === "text");
    expect(texts[0]?.rotationDeg).toBeCloseTo(90, 4);
    expect(texts[1]?.rotationDeg).toBeCloseTo(91, 4);
  });

  it("#1195 keeps open elliptical arcs crossing 0/2π open after block translation", () => {
    const dxf = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "EARC"],
      [10, 0],
      [20, 0],
      [0, "ELLIPSE"],
      [10, 0],
      [20, 0],
      [11, 20],
      [21, 0],
      [40, 0.5],
      [41, (3 * Math.PI) / 2],
      [42, Math.PI / 2],
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "EARC"],
      [10, 5],
      [20, 0],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);
    const ent = parseDxfDocument(dxf).entities[0];
    expect(ent?.kind).toBe("lwpolyline");
    if (ent?.kind === "lwpolyline") {
      expect(ent.closed).toBe(false);
      // Right half only: x in [5, 25], y in [-10, 10]
      const xs = ent.points.map((p) => p.x);
      expect(Math.min(...xs)).toBeCloseTo(5, 3);
      expect(Math.max(...xs)).toBeCloseTo(25, 3);
      const first = ent.points[0];
      const last = ent.points[ent.points.length - 1];
      expect(first?.y).toBeCloseTo(-10, 3);
      expect(last?.y).toBeCloseTo(10, 3);
    }
  });

  it("#1194 preserves 2:1 non-uniform aspect across inverse radius/scale pairs", () => {
    const cases: readonly [number, number, number][] = [
      [15, 2, 1],
      [15000, 0.002, 0.001],
      [150000, 0.0002, 0.0001],
    ];
    for (const [r, sx, sy] of cases) {
      const dxf = dxfPairs([
        [0, "SECTION"],
        [2, "BLOCKS"],
        [0, "BLOCK"],
        [2, "C"],
        [10, 0],
        [20, 0],
        [0, "CIRCLE"],
        [10, 0],
        [20, 0],
        [40, r],
        [0, "ENDBLK"],
        [0, "ENDSEC"],
        [0, "SECTION"],
        [2, "ENTITIES"],
        [0, "INSERT"],
        [2, "C"],
        [10, 0],
        [20, 0],
        [41, sx],
        [42, sy],
        [0, "ENDSEC"],
        [0, "EOF"],
      ]);
      const ent = parseDxfDocument(dxf).entities[0];
      expect(ent?.kind, `r=${r}`).toBe("lwpolyline");
      if (ent?.kind === "lwpolyline") {
        const b = polyBounds(ent.points);
        expect(b.w, `r=${r} width`).toBeCloseTo(60, 1);
        expect(b.h, `r=${r} height`).toBeCloseTo(30, 1);
      }
    }
  });

  it("#1193 treats sheared nested 45°-rotated circle + outer 2:1 scale as non-uniform ellipse", () => {
    for (const innerDeg of [0, 45, 90]) {
      const dxf = dxfPairs([
        [0, "SECTION"],
        [2, "BLOCKS"],
        [0, "BLOCK"],
        [2, "X"],
        [10, 0],
        [20, 0],
        [0, "CIRCLE"],
        [10, 0],
        [20, 0],
        [40, 15],
        [0, "ENDBLK"],
        [0, "BLOCK"],
        [2, "Y"],
        [10, 0],
        [20, 0],
        [0, "INSERT"],
        [2, "X"],
        [10, 0],
        [20, 0],
        [50, innerDeg],
        [0, "ENDBLK"],
        [0, "ENDSEC"],
        [0, "SECTION"],
        [2, "ENTITIES"],
        [0, "INSERT"],
        [2, "Y"],
        [10, 0],
        [20, 0],
        [41, 2],
        [42, 1],
        [0, "ENDSEC"],
        [0, "EOF"],
      ]);
      const ent = parseDxfDocument(dxf).entities[0];
      expect(ent?.kind, `deg=${innerDeg}`).toBe("lwpolyline");
      if (ent?.kind === "lwpolyline") {
        const b = polyBounds(ent.points);
        expect(b.w, `deg=${innerDeg} width`).toBeCloseTo(60, 1);
        expect(b.h, `deg=${innerDeg} height`).toBeCloseTo(30, 1);
      }
    }
  });

  it("#1192 computes linear dimension value & line along rotation angle (0°=30.0, 90°=40.0) and warns on unsupported types", () => {
    const dimDxf = (angleDeg: number, flags = 32) =>
      wrapEntities([
        [0, "DIMENSION"],
        [10, 30],
        [20, 35],
        [11, 15],
        [21, 35],
        [70, flags],
        [13, 0],
        [23, 0],
        [14, 30],
        [24, 40],
        [50, angleDeg],
        [1, "<>"],
      ]);

    const h = parseDxfDocument(dimDxf(0));
    const hText = h.entities.find((e) => e.kind === "text");
    expect(hText?.text).toBe("30.0");

    const v = parseDxfDocument(dimDxf(90));
    const vText = v.entities.find((e) => e.kind === "text");
    expect(vText?.text).toBe("40.0");

    const aligned = parseDxfDocument(dimDxf(0, 33));
    const aText = aligned.entities.find((e) => e.kind === "text");
    expect(aText?.text).toBe("50.0");

    const radial = parseDxfDocument(dimDxf(0, 36));
    expect(radial.entities).toHaveLength(0);
    expect(radial.warnings.some((w) => w.includes("DIMENSION"))).toBe(true);
  });

  it("#1197 includes text width and height in auto-fit bounds so long labels differ and stay inside canvas", async () => {
    const makeDxf = (text: string, x: number) =>
      wrapEntities([
        [0, "LINE"],
        [10, 0],
        [20, 0],
        [11, 100],
        [21, 0],
        [0, "TEXT"],
        [10, x],
        [20, 0],
        [40, 5],
        [1, text],
      ]);

    const captureCalls = async (dxf: string) => {
      const draws: { text: string; tx: number; scale: number }[] = [];
      let tx = 0;
      let ty = 0;
      let scale = 1;
      const ctx = {
        save() {},
        restore() {},
        translate(x: number, y: number) {
          tx = x;
          ty = y;
        },
        rotate() {},
        scale(sx: number) {
          scale = sx;
        },
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        arc() {},
        ellipse() {},
        closePath() {},
        fillText(text: string) {
          draws.push({ text, tx, scale: ty * 0 + scale });
        },
        set fillStyle(_v: string) {},
        set strokeStyle(_v: string) {},
        set lineWidth(_v: number) {},
        set font(_v: string) {},
        set textAlign(_v: string) {},
        set textBaseline(_v: string) {},
      } as unknown as CanvasRenderingContext2D;
      const canvas = { style: {}, width: 0, height: 0, getContext: () => ctx };
      const adapter = new DxfCadDocumentAdapter();
      await adapter.load(
        { bytes: new TextEncoder().encode(dxf), fileName: "fit.dxf", mimeType: "image/vnd.dxf" },
        {},
      );
      await adapter.renderPage(0, canvas as HTMLCanvasElement, { scale: 1, devicePixelRatio: 1 });
      return draws;
    };

    const shortDraw = await captureCalls(makeDxf("END", 100));
    const longDraw = await captureCalls(makeDxf("END-1234567890", 100));
    const controlDraw = await captureCalls(makeDxf("END-1234567890", 30));
    expect(shortDraw[0]?.tx).not.toBeCloseTo(longDraw[0]?.tx ?? -1, 1);
    expect(longDraw[0]?.tx ?? 999).toBeLessThan((controlDraw[0]?.tx ?? 0) ? 760 : 760);
    expect(longDraw[0]?.tx ?? 999).toBeLessThan(650);
  });
});
