import { describe, expect, it } from "vitest";
import { DxfCadDocumentAdapter } from "../src/adapters/dxf-adapter.js";
import {
  MAX_DXF_SPLINE_CONTROL_POINTS,
  MAX_DXF_SPLINE_FIT_POINTS,
  MAX_DXF_SPLINE_KNOTS,
  MAX_DXF_SPLINE_SAMPLES,
} from "../src/adapters/dxf-advanced.js";
import { parseDxfDocument } from "../src/adapters/dxf-parser.js";
import { cleanMtext, cleanMtextWithStats, MAX_DXF_TEXT_LENGTH } from "../src/adapters/dxf-text.js";
import { MAX_BLOCK_EXPANSIONS, MAX_EXPANDED_POINTS } from "../src/adapters/dxf-transform.js";
import { VellumError } from "../src/errors.js";

function dxfPairs(pairs: readonly (readonly [number, string | number])[]): string {
  return pairs.map(([c, v]) => `${c}\n${v}`).join("\n");
}

function wrapEntities(pairs: readonly (readonly [number, string | number])[]): string {
  return dxfPairs([[0, "SECTION"], [2, "ENTITIES"], ...pairs, [0, "ENDSEC"], [0, "EOF"]]);
}

interface TextDrawCall {
  text: string;
  x: number;
  y: number;
  font: string;
  fontPx: number;
  textAlign: string;
  textBaseline: string;
  tx: number;
  ty: number;
  rot: number;
  sx: number;
  sy: number;
}

function createRecordingCanvas(measuredWidthFactor = 0.6) {
  const calls: TextDrawCall[] = [];
  let tx = 0;
  let ty = 0;
  let rot = 0;
  let sx = 1;
  let sy = 1;
  let font = "";
  let textAlign = "left";
  let textBaseline = "alphabetic";
  const stack: Array<{
    tx: number;
    ty: number;
    rot: number;
    sx: number;
    sy: number;
    font: string;
    textAlign: string;
    textBaseline: string;
  }> = [];

  const parseFontPx = (f: string) => {
    const m = /^([0-9.]+)px/.exec(f);
    return m?.[1] ? Number.parseFloat(m[1]) : 0;
  };

  const ctx = {
    save() {
      stack.push({ tx, ty, rot, sx, sy, font, textAlign, textBaseline });
    },
    restore() {
      const prev = stack.pop();
      if (!prev) return;
      tx = prev.tx;
      ty = prev.ty;
      rot = prev.rot;
      sx = prev.sx;
      sy = prev.sy;
      font = prev.font;
      textAlign = prev.textAlign;
      textBaseline = prev.textBaseline;
    },
    translate(x: number, y: number) {
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      tx += (x * cos - y * sin) * sx;
      ty += (x * sin + y * cos) * sy;
    },
    rotate(rad: number) {
      rot += rad;
    },
    scale(nx: number, ny: number) {
      sx *= nx;
      sy *= ny;
    },
    measureText(text: string) {
      const px = parseFontPx(font);
      return { width: text.length * px * measuredWidthFactor };
    },
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    arc() {},
    ellipse() {},
    closePath() {},
    fill() {},
    fillText(text: string, x: number, y: number) {
      calls.push({
        text,
        x,
        y,
        font,
        fontPx: parseFontPx(font),
        textAlign,
        textBaseline,
        tx,
        ty,
        rot,
        sx,
        sy,
      });
    },
    set fillStyle(_v: string) {},
    set strokeStyle(_v: string) {},
    set lineWidth(_v: number) {},
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: string) {
      textAlign = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: string) {
      textBaseline = v;
    },
  } as unknown as CanvasRenderingContext2D;

  const canvas = { style: {}, width: 0, height: 0, getContext: () => ctx } as HTMLCanvasElement;
  return { canvas, calls };
}

async function renderDxf(dxf: string, scale = 1, dpr = 1, measuredWidthFactor = 0.6) {
  const { canvas, calls } = createRecordingCanvas(measuredWidthFactor);
  const adapter = new DxfCadDocumentAdapter();
  await adapter.load(
    { bytes: new TextEncoder().encode(dxf), fileName: "test.dxf", mimeType: "image/vnd.dxf" },
    {},
  );
  await adapter.renderPage(0, canvas, { scale, devicePixelRatio: dpr });
  return { calls, warnings: adapter.getWarnings() };
}

describe("Phase 107-2 — DXF block/text/curve caps, MTEXT \\P, Fit/Aligned text, and text scale", () => {
  it("#1284 caps total block expansions for empty-block bombs with VellumError", () => {
    const blocks: string[] = ["0\nBLOCK\n2\nB0\n10\n0\n20\n0\n0\nENDBLK"];
    for (let i = 1; i <= 7; i++) {
      const inserts = Array.from({ length: 8 }, () => `0\nINSERT\n2\nB${i - 1}\n10\n0\n20\n0`).join(
        "\n",
      );
      blocks.push(`0\nBLOCK\n2\nB${i}\n10\n0\n20\n0\n${inserts}\n0\nENDBLK`);
    }
    const bomb = [
      "0\nSECTION\n2\nBLOCKS",
      ...blocks,
      "0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB7\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF",
    ].join("\n");

    expect(MAX_BLOCK_EXPANSIONS).toBe(150_000);
    expect(() => parseDxfDocument(bomb)).toThrow(VellumError);
    expect(() => parseDxfDocument(bomb)).toThrow(/expansion count/i);
  });

  it("#1284 caps cumulative expanded point count while preserving normal nested blocks and arrays", () => {
    const verts: Array<readonly [number, number]> = [];
    for (let i = 0; i < 1000; i++) {
      verts.push([10, i], [20, i % 10]);
    }
    const manyPoints = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "POLY"],
      [10, 0],
      [20, 0],
      [0, "LWPOLYLINE"],
      [70, 0],
      ...verts,
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "POLY"],
      [10, 0],
      [20, 0],
      [70, 600], // 600 * 1000 = 600_000 points > MAX_EXPANDED_POINTS (only 600 entities)
      [71, 1],
      [44, 1],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);

    expect(MAX_EXPANDED_POINTS).toBe(500_000);
    expect(() => parseDxfDocument(manyPoints)).toThrow(VellumError);
    expect(() => parseDxfDocument(manyPoints)).toThrow(/point limit/i);

    const normal = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "LEAF"],
      [10, 0],
      [20, 0],
      [0, "LINE"],
      [10, 0],
      [20, 0],
      [11, 5],
      [21, 0],
      [0, "ENDBLK"],
      [0, "BLOCK"],
      [2, "PAIR"],
      [10, 0],
      [20, 0],
      [0, "INSERT"],
      [2, "LEAF"],
      [10, 0],
      [20, 0],
      [0, "INSERT"],
      [2, "LEAF"],
      [10, 10],
      [20, 0],
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "PAIR"],
      [10, 0],
      [20, 0],
      [70, 3],
      [71, 2],
      [44, 20],
      [45, 10],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);
    const parsed = parseDxfDocument(normal);
    expect(parsed.entities).toHaveLength(12);
    expect(parsed.warnings).toEqual([]);
  });

  it("#1291 cleans MTEXT formatting in strictly linear O(n) steps (deterministic N -> 2N)", () => {
    const n = 1500;
    const inputs: Array<[string, (k: number) => string]> = [
      ["unclosed \\f", (k) => "\\f".repeat(k)],
      ["unclosed \\S", (k) => "\\S".repeat(k)],
      ["mixed valid", (k) => "\\fArial;\\Lnote\\l \\S1/2;\\P".repeat(Math.floor(k / 24))],
    ];
    for (const [label, make] of inputs) {
      const s1 = cleanMtextWithStats(make(n));
      const s2 = cleanMtextWithStats(make(n * 2));
      expect(s1.truncated, label).toBe(false);
      expect(s2.truncated, label).toBe(false);
      const ratio = s2.steps / Math.max(1, s1.steps);
      expect(ratio, `${label} ratio=${ratio.toFixed(3)}`).toBeGreaterThanOrEqual(1.9);
      expect(ratio, `${label} ratio=${ratio.toFixed(3)}`).toBeLessThanOrEqual(2.1);
    }
  });

  it("#1291 caps text length and spline control/knot/fit points with warnings while keeping normal curves", () => {
    const longText = "A".repeat(MAX_DXF_TEXT_LENGTH + 500);
    const chunkedMtext: Array<readonly [number, string | number]> = [];
    for (let i = 0; i < 40; i++) chunkedMtext.push([3, "B".repeat(250)]);
    const textDxf = wrapEntities([
      [0, "TEXT"],
      [10, 0],
      [20, 0],
      [40, 4],
      [1, longText],
      [0, "MTEXT"],
      [10, 0],
      [20, 20],
      [40, 4],
      ...chunkedMtext,
      [1, "END"],
      [0, "DIMENSION"],
      [10, 0],
      [20, 40],
      [13, 0],
      [23, 0],
      [14, 50],
      [24, 0],
      [1, "C".repeat(MAX_DXF_TEXT_LENGTH + 10)],
    ]);
    const parsedText = parseDxfDocument(textDxf);
    const texts = parsedText.entities.filter((e) => e.kind === "text");
    expect(texts).toHaveLength(3);
    for (const t of texts) expect(t.text.length).toBeLessThanOrEqual(MAX_DXF_TEXT_LENGTH);
    expect(parsedText.warnings.some((w) => w.includes("TEXT text exceeded"))).toBe(true);
    expect(parsedText.warnings.some((w) => w.includes("MTEXT text exceeded"))).toBe(true);
    expect(parsedText.warnings.some((w) => w.includes("DIMENSION text exceeded"))).toBe(true);

    const splinePairs: Array<readonly [number, string | number]> = [
      [0, "SPLINE"],
      [71, 3],
    ];
    for (let i = 0; i < MAX_DXF_SPLINE_KNOTS + 10; i++) splinePairs.push([40, i]);
    for (let i = 0; i < MAX_DXF_SPLINE_CONTROL_POINTS + 10; i++) {
      splinePairs.push([10, i], [20, Math.sin(i * 0.1) * 10]);
    }
    for (let i = 0; i < MAX_DXF_SPLINE_FIT_POINTS + 10; i++) splinePairs.push([11, i], [21, 0]);
    const parsedSpline = parseDxfDocument(wrapEntities(splinePairs));
    const poly = parsedSpline.entities.find((e) => e.kind === "lwpolyline");
    expect(poly?.kind).toBe("lwpolyline");
    if (poly?.kind === "lwpolyline") {
      expect(poly.points.length).toBeLessThanOrEqual(MAX_DXF_SPLINE_SAMPLES + 1);
    }
    expect(parsedSpline.warnings.some((w) => w.includes("control points capped"))).toBe(true);
    expect(parsedSpline.warnings.some((w) => w.includes("knots capped"))).toBe(true);
    expect(parsedSpline.warnings.some((w) => w.includes("fit points capped"))).toBe(true);

    // Normal spline renders cleanly with zero warnings
    const normalSpline = wrapEntities([
      [0, "SPLINE"],
      [71, 3],
      [40, 0],
      [40, 0],
      [40, 0],
      [40, 0],
      [40, 1],
      [40, 1],
      [40, 1],
      [40, 1],
      [10, 0],
      [20, 0],
      [10, 10],
      [20, 20],
      [10, 30],
      [20, 20],
      [10, 40],
      [20, 0],
    ]);
    const parsedNormal = parseDxfDocument(normalSpline);
    expect(parsedNormal.warnings).toEqual([]);
    expect(parsedNormal.entities).toHaveLength(1);
    expect(parsedNormal.entities[0]?.kind).toBe("lwpolyline");
  });

  it("#1645 preserves MTEXT \\P line breaks, aligns whole block by code 71, and includes all lines in bounds", async () => {
    expect(cleanMtext("첫째 줄\\P둘째 줄\\P셋째 줄")).toBe("첫째 줄\n둘째 줄\n셋째 줄");
    expect(cleanMtext("리터럴\\\\P유지")).toBe("리터럴\\P유지");

    const buildMtextDxf = (attach: number) =>
      wrapEntities([
        [0, "LINE"],
        [10, 0],
        [20, 0],
        [11, 100],
        [21, 0],
        [0, "LINE"],
        [10, 0],
        [20, 60],
        [11, 100],
        [21, 60],
        [0, "MTEXT"],
        [10, 50],
        [20, 30],
        [40, 5],
        [71, attach],
        [1, "첫째 줄\\P둘째 줄\\P셋째 줄"],
      ]);

    const top = await renderDxf(buildMtextDxf(1));
    expect(top.calls.map((c) => c.text)).toEqual(["첫째 줄", "둘째 줄", "셋째 줄"]);
    expect(top.calls[0]?.textBaseline).toBe("top");
    expect(top.calls[0]?.y).toBeCloseTo(0, 4);
    expect(top.calls[1]?.y ?? 0).toBeGreaterThan(0);
    expect(top.calls[2]?.y ?? 0).toBeCloseTo((top.calls[1]?.y ?? 0) * 2, 4);

    const mid = await renderDxf(buildMtextDxf(5));
    expect(mid.calls.map((c) => c.text)).toEqual(["첫째 줄", "둘째 줄", "셋째 줄"]);
    expect(mid.calls[0]?.textAlign).toBe("center");
    expect(mid.calls[0]?.textBaseline).toBe("middle");
    expect(mid.calls[1]?.y).toBeCloseTo(0, 4);
    expect(mid.calls[0]?.y).toBeCloseTo(-(mid.calls[2]?.y ?? 0), 4);

    const bot = await renderDxf(buildMtextDxf(9));
    expect(bot.calls.map((c) => c.text)).toEqual(["첫째 줄", "둘째 줄", "셋째 줄"]);
    expect(bot.calls[0]?.textAlign).toBe("right");
    expect(bot.calls[0]?.textBaseline).toBe("bottom");
    expect(bot.calls[2]?.y).toBeCloseTo(0, 4);
    expect(bot.calls[0]?.y ?? 0).toBeLessThan(bot.calls[1]?.y ?? 0);

    // Tall multi-line MTEXT expands fit bounds relative to a single line
    const tallMulti = wrapEntities([
      [0, "LINE"],
      [10, 0],
      [20, 0],
      [11, 100],
      [21, 0],
      [0, "MTEXT"],
      [10, 0],
      [20, 0],
      [40, 10],
      [71, 7],
      [1, "L1\\PL2\\PL3\\PL4\\PL5\\PL6\\PL7\\PL8"],
    ]);
    const tallSingle = wrapEntities([
      [0, "LINE"],
      [10, 0],
      [20, 0],
      [11, 100],
      [21, 0],
      [0, "MTEXT"],
      [10, 0],
      [20, 0],
      [40, 10],
      [71, 7],
      [1, "L1"],
    ]);
    const multiRes = await renderDxf(tallMulti);
    const singleRes = await renderDxf(tallSingle);
    expect(multiRes.calls[0]?.fontPx ?? 999).toBeLessThan(singleRes.calls[0]?.fontPx ?? 0);
  });

  it("#1646 draws TEXT 72=3 (Aligned) and 72=5 (Fit) between first and second points including tilt", async () => {
    const build = (hAlign: number, x2: number, y2: number, text = "TITLE") =>
      wrapEntities([
        [0, "LINE"],
        [10, 0],
        [20, 0],
        [11, 100],
        [21, 80],
        [0, "TEXT"],
        [10, 10],
        [20, 20],
        [11, x2],
        [21, y2],
        [40, 6],
        [72, hAlign],
        [1, text],
      ]);

    const parsedFit = parseDxfDocument(build(5, 60, 20)).entities.find((e) => e.kind === "text");
    expect(parsedFit).toMatchObject({ x: 10, y: 20, x2: 60, y2: 20, hAlign: 5 });

    const fit = await renderDxf(build(5, 60, 20));
    const aligned = await renderDxf(build(3, 60, 20));
    const right = await renderDxf(build(2, 60, 20));
    expect(fit.calls[0]?.tx ?? 999).toBeLessThan(right.calls[0]?.tx ?? 0);
    // Fit preserves height (sy === 1) while scaling horizontal width to span (10,20)->(60,20)
    expect(fit.calls[0]?.sy).toBeCloseTo(1, 5);
    expect(fit.calls[0]?.sx).toBeGreaterThan(1);
    // Aligned preserves aspect ratio (sx === sy)
    expect(aligned.calls[0]?.sx).toBeCloseTo(aligned.calls[0]?.sy ?? -1, 5);
    expect(aligned.calls[0]?.sx).toBeGreaterThan(1);
    // Right-aligned still anchors at second point with right alignment
    expect(right.calls[0]?.textAlign).toBe("right");

    // Tilted from (10,20) to (40,60): angle in world is +atan2(40,30), in canvas (Y down) is -atan2(40,30)
    const tilted = await renderDxf(build(5, 40, 60));
    expect(tilted.calls[0]?.rot).toBeCloseTo(-Math.atan2(40, 30), 4);

    // Inside translated+rotated INSERT both points transform together
    const inBlock = dxfPairs([
      [0, "SECTION"],
      [2, "BLOCKS"],
      [0, "BLOCK"],
      [2, "B"],
      [10, 0],
      [20, 0],
      [0, "TEXT"],
      [10, 0],
      [20, 0],
      [11, 20],
      [21, 0],
      [40, 4],
      [72, 3],
      [1, "FIT"],
      [0, "ENDBLK"],
      [0, "ENDSEC"],
      [0, "SECTION"],
      [2, "ENTITIES"],
      [0, "INSERT"],
      [2, "B"],
      [10, 10],
      [20, 10],
      [50, 90],
      [0, "ENDSEC"],
      [0, "EOF"],
    ]);
    const blockText = parseDxfDocument(inBlock).entities.find((e) => e.kind === "text");
    expect(blockText?.x).toBeCloseTo(10, 4);
    expect(blockText?.y).toBeCloseTo(10, 4);
    expect(blockText?.x2).toBeCloseTo(10, 4);
    expect(blockText?.y2).toBeCloseTo(30, 4);
    expect(blockText?.rotationDeg).toBeCloseTo(90, 4);
  });

  it("#1648 draws small text on A1 841x594 sheet proportionally without 9px floor so zoom resolves overlap", async () => {
    const a1 = wrapEntities([
      [0, "LWPOLYLINE"],
      [70, 1],
      [10, 0],
      [20, 0],
      [10, 841],
      [20, 0],
      [10, 841],
      [20, 594],
      [10, 0],
      [20, 594],
      [0, "TEXT"],
      [10, 20],
      [20, 24],
      [40, 2.5],
      [1, "LINE ONE"],
      [0, "TEXT"],
      [10, 20],
      [20, 20],
      [40, 2.5],
      [1, "LINE TWO"],
    ]);

    const fit = await renderDxf(a1, 1, 1);
    const zoomed = await renderDxf(a1, 4, 1);
    const fitSpacing = Math.abs((fit.calls[1]?.ty ?? 0) - (fit.calls[0]?.ty ?? 0));
    const zoomSpacing = Math.abs((zoomed.calls[1]?.ty ?? 0) - (zoomed.calls[0]?.ty ?? 0));
    const fitFont = fit.calls[0]?.fontPx ?? 999;
    const zoomFont = zoomed.calls[0]?.fontPx ?? 999;

    expect(fitFont).toBeLessThan(3);
    expect(fitFont).toBeCloseTo((2.5 * 720) / 841, 2);
    expect(fitSpacing).toBeGreaterThan(fitFont);
    expect(zoomFont).toBeCloseTo(fitFont * 4, 2);
    expect(zoomSpacing).toBeCloseTo(fitSpacing * 4, 2);
    expect(zoomSpacing).toBeGreaterThan(zoomFont);
  });
});
