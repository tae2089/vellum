import { describe, expect, it } from "vitest";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { aciToHex } from "../src/adapters/dxf-tables.js";
import { cleanDxfText, cleanMtext, resolveMtextAttachment } from "../src/adapters/dxf-text.js";

function dxfPairs(pairs: readonly (readonly [number, string | number])[]): string {
  return pairs.map(([c, v]) => `${c}\n${v}`).join("\n");
}

function wrapEntities(entityPairs: readonly (readonly [number, string | number])[]): string {
  return dxfPairs([[0, "SECTION"], [2, "ENTITIES"], ...entityPairs, [0, "ENDSEC"], [0, "EOF"]]);
}

describe("Phase 49-1 DXF rendering & parser fixes", () => {
  it("#1494 maps all ACI colors 1..255 distinctly and inherits BYBLOCK color from INSERT", () => {
    const colors = [20, 80, 110, 200].map((c) => aciToHex(c));
    expect(new Set(colors).size).toBe(4);
    for (const hex of colors) {
      expect(hex).not.toBe("#1d4ed8");
      expect(hex).toMatch(/^#[0-9a-f]{6}$/);
    }
    for (let i = 1; i <= 255; i++) {
      const hex = aciToHex(i, "#010203");
      expect(hex, `ACI ${i}`).not.toBe("#010203");
      expect(hex, `ACI ${i}`).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(aciToHex(1)).toBe("#dc2626");

    const dxf = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "PIPE"],
      [10, 0],
      [20, 0],
      [0, "LINE"],
      [62, 0], // BYBLOCK
      [10, 0],
      [20, 0],
      [11, 10],
      [21, 0],
      [0, "LINE"],
      [62, 3], // explicit green should remain green
      [10, 0],
      [20, 5],
      [11, 10],
      [21, 5],
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "PIPE"],
      [62, 1], // red
      [10, 0],
      [20, 0],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);
    const parsed = parseDxfDocument(dxf);
    expect(parsed.entities).toHaveLength(2);
    expect(parsed.entities[0]?.colorIndex).toBe(1);
    expect(parsed.entities[1]?.colorIndex).toBe(3);
  });

  it("#1493 expands polyline hatch boundary bulge (code 42) into arc vertices", () => {
    const dxf = wrapEntities([
      [0, "HATCH"],
      [92, 2], // polyline boundary flag
      [72, 1], // has bulge
      [73, 1], // closed
      [93, 2], // 2 vertices forming a circle with bulge=1
      [10, 0],
      [20, 0],
      [42, 1],
      [10, 20],
      [20, 0],
      [42, 1],
      [98, 1],
    ]);
    const parsed = parseDxfDocument(dxf);
    const loop = parsed.entities.find((e) => e.kind === "lwpolyline");
    expect(loop?.kind).toBe("lwpolyline");
    if (loop?.kind === "lwpolyline") {
      expect(loop.points.length).toBeGreaterThan(8);
      const maxY = Math.max(...loop.points.map((p) => p.y));
      const minY = Math.min(...loop.points.map((p) => p.y));
      expect(maxY).toBeGreaterThan(8);
      expect(minY).toBeLessThan(-8);
    }
  });

  it("#1492 applies MTEXT code 71 nine attachment points and ignores code 72 drawing direction", () => {
    const expected: readonly [number, number, number][] = [
      [1, 0, 3],
      [2, 1, 3],
      [3, 2, 3],
      [4, 0, 2],
      [5, 1, 2],
      [6, 2, 2],
      [7, 0, 1],
      [8, 1, 1],
      [9, 2, 1],
    ];
    for (const [pt, h, v] of expected) {
      expect(resolveMtextAttachment(pt)).toEqual({ hAlign: h, vAlign: v });
    }

    const dxf = wrapEntities([
      [0, "MTEXT"],
      [10, 50],
      [20, 50],
      [40, 5],
      [71, 5], // Middle-Center
      [72, 1], // L-to-R drawing direction (must NOT override hAlign to center/right)
      [1, "CENTER"],
      [0, "MTEXT"],
      [10, 100],
      [20, 0],
      [40, 5],
      [71, 9], // Bottom-Right
      [72, 5], // ByStyle drawing direction
      [1, "BR"],
    ]);
    const parsed = parseDxfDocument(dxf);
    const texts = parsed.entities.filter((e) => e.kind === "text");
    expect(texts).toHaveLength(2);
    expect(texts[0]).toMatchObject({ text: "CENTER", hAlign: 1, vAlign: 2 });
    expect(texts[1]).toMatchObject({ text: "BR", hAlign: 2, vAlign: 1 });
  });

  it("#1491 resolves block names case-insensitively and warns on missing blocks", () => {
    const dxf = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "Door"],
      [10, 0],
      [20, 0],
      [0, "LINE"],
      [10, 0],
      [20, 0],
      [11, 5],
      [21, 0],
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "DOOR"],
      [10, 10],
      [20, 20],
      [0, "INSERT"],
      [2, "NO_SUCH_BLOCK"],
      [10, 0],
      [20, 0],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);
    const parsed = parseDxfDocument(dxf);
    expect(parsed.entities).toHaveLength(1);
    expect(parsed.entities[0]).toMatchObject({ kind: "line", x1: 10, y1: 20, x2: 15, y2: 20 });
    expect(parsed.warnings.some((w) => w.includes("NO_SUCH_BLOCK"))).toBe(true);
  });

  it("#1488 shows only model space, warns about paper space (67=1), and hides invisible (60=1)", () => {
    const dxf = wrapEntities([
      [0, "LINE"],
      [10, 0],
      [20, 0],
      [11, 10],
      [21, 0],
      [0, "LINE"],
      [67, 1], // paper space
      [10, 0],
      [20, 0],
      [11, 999],
      [21, 999],
      [0, "LINE"],
      [60, 1], // invisible
      [10, 0],
      [20, 10],
      [11, 10],
      [21, 10],
      [0, "HATCH"],
      [60, 1], // invisible hatch
      [92, 2],
      [93, 3],
      [10, 0],
      [20, 0],
      [10, 10],
      [20, 0],
      [10, 5],
      [20, 10],
    ]);
    const parsed = parseDxfDocument(dxf);
    expect(parsed.entities).toHaveLength(1);
    expect(parsed.entities[0]).toMatchObject({ kind: "line", x2: 10, y2: 0 });
    expect(parsed.warnings.some((w) => /paper-space/i.test(w) && w.includes("(1)"))).toBe(true);
  });

  it("#1211 preserves text after zero-arg codes, formats \\S fractions, decodes \\U+XXXX and %% across TEXT/MTEXT/DIM", () => {
    expect(cleanMtext("\\L주의\\l 만지지 마시오; 위험")).toBe("주의 만지지 마시오; 위험");
    expect(cleanMtext("볼트 \\S1/2; 사용")).toBe("볼트 1/2 사용");
    expect(cleanMtext("5\\S+0.1^-0.2;")).toBe("5+0.1/-0.2");
    expect(cleanMtext("\\O경로\\o C:\\\\temp; 확인")).toBe("경로 C:\\temp; 확인");
    expect(cleanDxfText("\\U+AC00\\U+B098 %%c50 %%p0.1 90%%d")).toBe("가나 Ø50 ±0.1 90°");

    const dxf = wrapEntities([
      [0, "MTEXT"],
      [10, 0],
      [20, 0],
      [40, 4],
      [1, "\\L주의\\l 만지지 마시오; \\S1/2; \\U+AC00"],
      [0, "TEXT"],
      [10, 0],
      [20, 10],
      [40, 4],
      [1, "%%c50 %%p0.1 90%%d \\U+B098"],
      [0, "DIMENSION"],
      [10, 0],
      [20, 20],
      [13, 0],
      [23, 0],
      [14, 50],
      [24, 0],
      [1, "%%c50\\S+0.1^-0.2; \\U+AC00"],
    ]);
    const parsed = parseDxfDocument(dxf);
    const texts = parsed.entities.filter((e) => e.kind === "text").map((e) => e.text);
    expect(texts).toContain("주의 만지지 마시오; 1/2 가");
    expect(texts).toContain("Ø50 ±0.1 90° 나");
    expect(texts).toContain("Ø50+0.1/-0.2 가");
  });
});
