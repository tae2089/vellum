import { describe, expect, it, vi } from "vitest";
import {
  blendColors,
  parsePatternFgRatio,
  resolveHslColor,
  resolvePresetColor,
  resolveScrgbColor,
} from "../src/adapters/pptx/pptx-color-utils.js";
import {
  buildConnectorPoints,
  computeConnectorEndAngle,
  drawConnectorPath,
} from "../src/adapters/pptx/pptx-connector.js";
import { parseCustomGeom, traceCustomPath } from "../src/adapters/pptx/pptx-custom-geom.js";
import { renderPptxSlideToCanvas } from "../src/adapters/pptx/pptx-renderer.js";
import { walkShapeTree } from "../src/adapters/pptx/pptx-shapes.js";
import { parsePptxConnector } from "../src/adapters/pptx/pptx-style-refs.js";
import {
  type PptxThemeColors,
  parseSlideBackgroundRich,
  resolveDrawingColor,
} from "../src/adapters/pptx/pptx-theme.js";
import type { PptxParsedPresentation, PptxSlide } from "../src/adapters/pptx/pptx-types.js";

const THEME: PptxThemeColors = new Map([
  ["dk1", "#0f172a"],
  ["lt1", "#ffffff"],
  ["accent1", "#2563eb"],
]);

function makeCtxRecorder() {
  const ops: Array<{ op: string; args: unknown[] }> = [];
  const state = {
    fillStyle: "" as string | CanvasGradient | CanvasPattern,
    strokeStyle: "" as string | CanvasGradient | CanvasPattern,
    lineWidth: 1,
    globalAlpha: 1,
  };
  const rec = (op: string) =>
    vi.fn((...args: unknown[]) => {
      ops.push({ op, args });
    });
  const ctx = {
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      state.fillStyle = v;
      ops.push({ op: "setFillStyle", args: [v] });
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      state.strokeStyle = v;
      ops.push({ op: "setStrokeStyle", args: [v] });
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
      ops.push({ op: "setLineWidth", args: [v] });
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
      ops.push({ op: "setGlobalAlpha", args: [v] });
    },
    save: rec("save"),
    restore: rec("restore"),
    translate: rec("translate"),
    rotate: rec("rotate"),
    scale: rec("scale"),
    beginPath: rec("beginPath"),
    moveTo: rec("moveTo"),
    lineTo: rec("lineTo"),
    bezierCurveTo: rec("bezierCurveTo"),
    quadraticCurveTo: rec("quadraticCurveTo"),
    ellipse: rec("ellipse"),
    rect: rec("rect"),
    roundRect: rec("roundRect"),
    closePath: rec("closePath"),
    clip: rec("clip"),
    fill: rec("fill"),
    stroke: rec("stroke"),
    fillRect: rec("fillRect"),
    drawImage: rec("drawImage"),
    setLineDash: rec("setLineDash"),
    fillText: rec("fillText"),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, ops };
}

function makeMockCanvas(ctx: CanvasRenderingContext2D): HTMLCanvasElement {
  return {
    width: 720,
    height: 405,
    style: {},
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

describe("Phase 102-4 #1668: prstClr, hslClr, and scrgbClr color parsing", () => {
  it("resolves preset, HSL, and scRGB colors with modifiers", () => {
    expect(resolvePresetColor("red")).toBe("#ff0000");
    expect(resolvePresetColor("White")).toBe("#ffffff");
    expect(resolvePresetColor("cornflowerBlue")).toBe("#6495ed");
    expect(resolveHslColor("0", "100000", "50000")).toBe("#ff0000");
    expect(resolveHslColor("7200000", "100000", "50000")).toBe("#00ff00");
    expect(resolveHslColor("14400000", "100000", "50000")).toBe("#0000ff");
    expect(resolveScrgbColor("100000", "0", "0")).toBe("#ff0000");
    expect(resolveScrgbColor("0", "50000", "100000")).toBe("#0080ff");
    expect(resolveDrawingColor(`<a:prstClr val="red"/>`, THEME)).toBe("#ff0000");
    expect(
      resolveDrawingColor(`<a:prstClr val="white"><a:alpha val="50000"/></a:prstClr>`, THEME),
    ).toBe("rgba(255, 255, 255, 0.5)");
    expect(resolveDrawingColor(`<a:hslClr hue="0" sat="100000" lum="50000"/>`, THEME)).toBe(
      "#ff0000",
    );
    expect(resolveDrawingColor(`<a:scrgbClr r="100000" g="0" b="0"/>`, THEME)).toBe("#ff0000");
  });

  it("applies prstClr/hslClr/scrgbClr to shape fills, strokes, text, and slide backgrounds", () => {
    const xml = `<p:spTree>
      <p:sp>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>
          <a:solidFill><a:prstClr val="red"/></a:solidFill>
          <a:ln w="25400"><a:solidFill><a:hslClr hue="14400000" sat="100000" lum="50000"/></a:solidFill></a:ln>
        </p:spPr>
        <p:txBody><a:p><a:r><a:rPr><a:solidFill><a:prstClr val="white"/></a:solidFill></a:rPr><a:t>Hi</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>
          <a:solidFill><a:hslClr hue="0" sat="100000" lum="50000"/></a:solidFill>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>
          <a:solidFill><a:scrgbClr r="100000" g="0" b="0"/></a:solidFill>
        </p:spPr>
      </p:sp>
    </p:spTree>`;
    const out = walkShapeTree(xml, {
      rels: new Map(),
      chartMap: new Map(),
      theme: THEME,
      slideNumber: 1,
    });
    expect(out.textBoxes).toHaveLength(3);
    expect(out.textBoxes[0]?.fillColor).toBe("#ff0000");
    expect(out.textBoxes[0]?.strokeColor).toBe("#0000ff");
    expect(out.textBoxes[0]?.paragraphs[0]?.runs?.[0]?.color).toBe("#ffffff");
    expect(out.textBoxes[1]?.fillColor).toBe("#ff0000");
    expect(out.textBoxes[2]?.fillColor).toBe("#ff0000");

    const bg = parseSlideBackgroundRich(
      `<p:bg><p:bgPr><a:solidFill><a:scrgbClr r="0" g="100000" b="0"/></a:solidFill></p:bgPr></p:bg>`,
      THEME,
    );
    expect(bg?.color).toBe("#00ff00");
  });
});

describe("Phase 102-4 #1676: a:grpFill inherits nearest ancestor group fill", () => {
  it("inherits green fill from parent group and respects nested override & noFill", () => {
    const xml = `<p:spTree>
      <p:grpSp>
        <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1270000"/></a:xfrm>
          <a:solidFill><a:srgbClr val="008000"/></a:solidFill>
        </p:grpSpPr>
        <p:sp>
          <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:grpFill/></p:spPr>
        </p:sp>
        <p:grpSp>
          <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/><a:chOff x="0" y="0"/><a:chExt cx="635000" cy="635000"/></a:xfrm>
            <a:solidFill><a:srgbClr val="ff0000"/></a:solidFill>
          </p:grpSpPr>
          <p:sp>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/></a:xfrm><a:grpFill/></p:spPr>
          </p:sp>
        </p:grpSp>
      </p:grpSp>
    </p:spTree>`;
    const out = walkShapeTree(xml, {
      rels: new Map(),
      chartMap: new Map(),
      theme: THEME,
      slideNumber: 1,
    });
    expect(out.textBoxes).toHaveLength(2);
    expect(out.textBoxes[0]?.fillColor).toBe("#008000");
    expect(out.textBoxes[1]?.fillColor).toBe("#ff0000");
  });

  it("does not leak a child group's fill back into a sibling before it", () => {
    const xml = `<p:spTree>
      <p:grpSp>
        <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="1270000"/></a:xfrm></p:grpSpPr>
        <p:grpSp>
          <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="635000"/><a:chOff x="0" y="0"/><a:chExt cx="635000" cy="635000"/></a:xfrm>
            <a:solidFill><a:srgbClr val="00ff00"/></a:solidFill>
          </p:grpSpPr>
          <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="127000" cy="127000"/></a:xfrm><a:grpFill/></p:spPr></p:sp>
        </p:grpSp>
        <p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="127000" cy="127000"/></a:xfrm><a:grpFill/></p:spPr></p:sp>
      </p:grpSp>
    </p:spTree>`;
    const out = walkShapeTree(xml, {
      rels: new Map(),
      chartMap: new Map(),
      theme: THEME,
      slideNumber: 1,
    });
    expect(out.textBoxes).toHaveLength(1);
    expect(out.textBoxes[0]?.fillColor).toBe("#00ff00");
  });
});

describe("Phase 102-4 #1670: a:pattFill pattern fill", () => {
  it("parses pct50 red/white pattern into fillPattern and blended representative fillColor", () => {
    expect(parsePatternFgRatio("pct50")).toBe(0.5);
    expect(blendColors("#ff0000", "#ffffff", 0.5)).toBe("#ff8080");
    const xml = `<p:spTree><p:sp><p:spPr>
      <a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>
      <a:pattFill prst="pct50">
        <a:fgClr><a:prstClr val="red"/></a:fgClr>
        <a:bgClr><a:prstClr val="white"/></a:bgClr>
      </a:pattFill>
    </p:spPr></p:sp></p:spTree>`;
    const out = walkShapeTree(xml, {
      rels: new Map(),
      chartMap: new Map(),
      theme: THEME,
      slideNumber: 1,
    });
    expect(out.textBoxes).toHaveLength(1);
    expect(out.textBoxes[0]?.fillPattern).toEqual({
      preset: "pct50",
      fgColor: "#ff0000",
      bgColor: "#ffffff",
    });
    expect(out.textBoxes[0]?.fillColor).toBe("#ff8080");
  });
});

describe("Phase 102-4 #1669: a:custGeom custom geometry paths", () => {
  it("parses moveTo, lnTo, cubicBezTo, quadBezTo, arcTo, and close and scales to box size", () => {
    const geom = parseCustomGeom(`<a:custGeom><a:pathLst><a:path w="100" h="100">
      <a:moveTo><a:pt x="50" y="0"/></a:moveTo>
      <a:lnTo><a:pt x="100" y="100"/></a:lnTo>
      <a:quadBezTo><a:pt x="50" y="80"/><a:pt x="0" y="100"/></a:quadBezTo>
      <a:cubicBezTo><a:pt x="10" y="60"/><a:pt x="20" y="30"/><a:pt x="30" y="20"/></a:cubicBezTo>
      <a:arcTo wR="10" hR="10" stAng="0" swAng="5400000"/>
      <a:close/>
    </a:path></a:pathLst></a:custGeom>`);
    expect(geom?.invalid).toBeUndefined();
    const firstPath = geom?.paths[0];
    expect(firstPath?.commands).toHaveLength(6);
    if (!firstPath) return;
    const { ctx, ops } = makeCtxRecorder();
    traceCustomPath(ctx, firstPath, 10, 20, 200, 100);
    expect(ops.some((o) => o.op === "moveTo" && o.args[0] === 110 && o.args[1] === 20)).toBe(true);
    expect(ops.some((o) => o.op === "lineTo" && o.args[0] === 210 && o.args[1] === 120)).toBe(true);
    expect(ops.some((o) => o.op === "quadraticCurveTo")).toBe(true);
    expect(ops.some((o) => o.op === "bezierCurveTo")).toBe(true);
    expect(ops.some((o) => o.op === "ellipse")).toBe(true);
    expect(ops.some((o) => o.op === "closePath")).toBe(true);
  });

  it("skips fallback rectangle fill and emits warning for invalid custGeom paths", async () => {
    const xml = `<p:spTree><p:sp><p:spPr>
      <a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>
      <a:custGeom><a:pathLst><a:path w="100" h="100"><a:unsupportedCmd/></a:path></a:pathLst></a:custGeom>
      <a:solidFill><a:srgbClr val="00aa00"/></a:solidFill>
    </p:spPr></p:sp></p:spTree>`;
    const out = walkShapeTree(xml, {
      rels: new Map(),
      chartMap: new Map(),
      theme: THEME,
      slideNumber: 1,
    });
    expect(out.textBoxes).toHaveLength(1);
    expect(out.textBoxes[0]?.customGeom?.invalid).toBe(true);

    const warnings: string[] = [];
    const { ctx, ops } = makeCtxRecorder();
    const slide: PptxSlide = {
      slideIndex: 0,
      title: "Invalid",
      backgroundColor: "#ffffff",
      textBoxes: out.textBoxes,
      images: [],
      tables: [],
      elements: out.elements,
    };
    const pres: PptxParsedPresentation = {
      title: "T",
      slideWidthPt: 720,
      slideHeightPt: 405,
      slides: [slide],
      media: new Map(),
    };
    await renderPptxSlideToCanvas(
      slide,
      pres,
      makeMockCanvas(ctx),
      { scale: 1, devicePixelRatio: 1 },
      new Map(),
      undefined,
      (w) => warnings.push(w),
    );
    expect(warnings.some((w) => w.includes("a:custGeom"))).toBe(true);
    expect(ops.some((o) => o.op === "rect")).toBe(false);
    expect(ops.some((o) => o.op === "fill")).toBe(false);
  });
});

describe("Phase 102-4 #1673: bentConnector / curvedConnector routing and arrowheads", () => {
  it("parses connectorType + avLst adjustments and computes orthogonal bent & curved paths", () => {
    const conn = parsePptxConnector(
      `<p:cxnSp><p:spPr>
        <a:prstGeom prst="bentConnector3"><a:avLst><a:gd name="adj1" fmla="val 25000"/></a:avLst></a:prstGeom>
        <a:ln w="25400"><a:solidFill><a:srgbClr val="1e293b"/></a:solidFill><a:tailEnd type="triangle"/></a:ln>
      </p:spPr></p:cxnSp>`,
      { x: 10, y: 20, width: 100, height: 80 },
      THEME,
    );
    expect(conn.connectorType).toBe("bentConnector3");
    expect(conn.adjustments?.adj1).toBe(0.25);
    const pts = buildConnectorPoints(conn);
    expect(pts).toEqual([
      [10, 20],
      [35, 20],
      [35, 100],
      [110, 100],
    ]);
    // Final segment is horizontal rightward (angle 0), NOT diagonal!
    expect(computeConnectorEndAngle(pts, true)).toBeCloseTo(0, 5);
    const { ctx, ops } = makeCtxRecorder();
    drawConnectorPath(ctx, conn);
    // 3 lineTo calls for the bent polyline + 2 lineTo calls for the tail arrowhead triangle.
    expect(ops.filter((o) => o.op === "lineTo")).toHaveLength(5);
    expect(ops.some((o) => o.op === "rotate" && Math.abs(Number(o.args[0])) < 1e-6)).toBe(true);
    const curved = { ...conn, connectorType: "curvedConnector3" };
    const rec2 = makeCtxRecorder();
    drawConnectorPath(rec2.ctx, curved);
    expect(rec2.ops.some((o) => o.op === "bezierCurveTo")).toBe(true);
    // bentConnector2 L-shape ends vertically downward (PI/2).
    const lPts = buildConnectorPoints({ ...conn, connectorType: "bentConnector2" });
    expect(computeConnectorEndAngle(lPts, true)).toBeCloseTo(Math.PI / 2, 5);
    // bentConnector5 respects adj1/adj2/adj3 and curvedConnector5 uses quadratic segments.
    const b5Pts = buildConnectorPoints({
      ...conn,
      connectorType: "bentConnector5",
      adjustments: { adj1: 0.2, adj2: 0.4, adj3: 0.8 },
    });
    expect(b5Pts).toHaveLength(6);
    expect(b5Pts[1]?.[0]).toBeCloseTo(30, 5);
    expect(b5Pts[2]?.[1]).toBeCloseTo(52, 5);
    expect(b5Pts[3]?.[0]).toBeCloseTo(90, 5);
    const rec5 = makeCtxRecorder();
    drawConnectorPath(rec5.ctx, {
      ...conn,
      connectorType: "curvedConnector5",
      adjustments: { adj1: 0.2, adj2: 0.4, adj3: 0.8 },
    });
    expect(rec5.ops.some((o) => o.op === "quadraticCurveTo")).toBe(true);
  });
});

describe("Phase 102-4 #1674: picture prstGeom clip, border stroke, and alphaModFix opacity", () => {
  it("parses and renders ellipse-clipped picture with 3pt red border and 30% opacity", async () => {
    const xml = `<p:spTree><p:pic>
      <p:blipFill><a:blip r:embed="rId1"><a:alphaModFix amt="30000"/></a:blip></p:blipFill>
      <p:spPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>
        <a:prstGeom prst="ellipse"/>
        <a:ln w="38100"><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></a:ln>
      </p:spPr>
    </p:pic></p:spTree>`;
    const out = walkShapeTree(xml, {
      rels: new Map([["rId1", "ppt/media/img1.png"]]),
      chartMap: new Map(),
      theme: THEME,
      slideNumber: 1,
    });
    expect(out.images).toHaveLength(1);
    const img = out.images[0];
    if (!img) return;
    expect(img.shapeType).toBe("ellipse");
    expect(img.strokeColor).toBe("#ff0000");
    expect(img.strokeWidth).toBeCloseTo(3, 1);
    expect(img.opacity).toBeCloseTo(0.3, 4);

    const { ctx, ops } = makeCtxRecorder();
    const fakeBmp = { width: 100, height: 100 } as unknown as ImageBitmap;
    const cache = new Map<string, ImageBitmap | null>([["ppt/media/img1.png", fakeBmp]]);
    const slide: PptxSlide = {
      slideIndex: 0,
      title: "Pic",
      backgroundColor: "#ffffff",
      textBoxes: [],
      images: [img],
      tables: [],
      elements: [{ kind: "image", item: img }],
    };
    const pres: PptxParsedPresentation = {
      title: "T",
      slideWidthPt: 720,
      slideHeightPt: 405,
      slides: [slide],
      media: new Map([["ppt/media/img1.png", new Uint8Array([1])]]),
    };
    await renderPptxSlideToCanvas(
      slide,
      pres,
      makeMockCanvas(ctx),
      { scale: 1, devicePixelRatio: 1 },
      cache,
    );
    expect(
      ops.some((o) => o.op === "setGlobalAlpha" && Math.abs(Number(o.args[0]) - 0.3) < 0.001),
    ).toBe(true);
    expect(ops.some((o) => o.op === "clip")).toBe(true);
    expect(ops.some((o) => o.op === "ellipse")).toBe(true);
    expect(ops.some((o) => o.op === "setStrokeStyle" && o.args[0] === "#ff0000")).toBe(true);
    expect(ops.some((o) => o.op === "stroke")).toBe(true);
  });
});
