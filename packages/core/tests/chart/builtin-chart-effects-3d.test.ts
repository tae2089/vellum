import { expect, test } from "vitest";
import { builtInChartEffects } from "../../src/adapters/office-chart/style-effects.js";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

const THEME = new Map([
  ["dk1", "#101d38"],
  ["lt1", "#f6efe8"],
  ["accent1", "#9f210c"],
  ["accent2", "#1e64c8"],
]);

interface MockGradient {
  kind: "linear";
  stops: Array<[number, string]>;
  addColorStop(offset: number, color: string): void;
}

function createRecordingCtx() {
  const rectFills: Array<{
    style: string | MockGradient;
    shadowBlur: number;
    shadowColor: string;
  }> = [];
  const pathFills: Array<{
    style: string | MockGradient;
    shadowBlur: number;
    shadowColor: string;
  }> = [];
  const strokes: Array<{ shadowBlur: number; shadowColor: string }> = [];
  const stateStack: Array<{ shadowBlur: number; shadowColor: string }> = [];
  const ctx = {
    fillStyle: "" as string | MockGradient,
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save() {
      stateStack.push({ shadowBlur: this.shadowBlur, shadowColor: this.shadowColor });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) {
        this.shadowBlur = prev.shadowBlur;
        this.shadowColor = prev.shadowColor;
      }
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    clip() {},
    setLineDash() {},
    strokeRect() {},
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient(): MockGradient {
      const grad: MockGradient = {
        kind: "linear",
        stops: [],
        addColorStop(offset: number, color: string) {
          this.stops.push([offset, color]);
        },
      };
      return grad;
    },
    fillRect() {
      rectFills.push({
        style: this.fillStyle,
        shadowBlur: this.shadowBlur,
        shadowColor: this.shadowColor,
      });
    },
    fill() {
      pathFills.push({
        style: this.fillStyle,
        shadowBlur: this.shadowBlur,
        shadowColor: this.shadowColor,
      });
    },
    stroke() {
      strokes.push({ shadowBlur: this.shadowBlur, shadowColor: this.shadowColor });
    },
    fillText() {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, rectFills, pathFills, strokes };
}

test("#3385 builtInChartEffects leaves flat styles 1-8 unstyled and adds shadow+gloss for 9-48", () => {
  expect(builtInChartEffects(1)).toBeUndefined();
  expect(builtInChartEffects(8)).toBeUndefined();
  expect(builtInChartEffects(12)).toMatchObject({
    shadow: { blur: 3 },
    gloss: { highlight: 0.16 },
  });
  expect(builtInChartEffects(28)?.gloss?.crisp).toBe(true);
  expect(builtInChartEffects(42)?.gloss?.crisp).toBe(true);
  expect(builtInChartEffects(42)?.shadow?.blur).toBeGreaterThan(0);
});

test("#3385 style 42 applies shadow and gloss gradient to bars, while explicit empty effectLst suppresses them", () => {
  const xml = (serSpPr: string) =>
    `<c:chartSpace><c:style val="42"/><c:chart><c:plotArea><c:barChart><c:ser>${serSpPr}<c:val><c:v>5</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;

  const inherited = resolveChartTheme(parseOoxmlChartXml(xml("")), THEME);
  const rec1 = createRecordingCtx();
  renderOoxmlChartToCanvas(rec1.ctx, inherited, { x: 0, y: 0, width: 400, height: 250 });
  const barFill = rec1.rectFills.at(-1);
  expect(barFill?.shadowBlur).toBeGreaterThan(0);
  expect(typeof barFill?.style).toBe("object");
  expect((barFill?.style as MockGradient | undefined)?.stops.length).toBe(4);

  const suppressed = resolveChartTheme(
    parseOoxmlChartXml(xml("<c:spPr><a:effectLst/></c:spPr>")),
    THEME,
  );
  const rec2 = createRecordingCtx();
  renderOoxmlChartToCanvas(rec2.ctx, suppressed, { x: 0, y: 0, width: 400, height: 250 });
  const flatBar = rec2.rectFills.at(-1);
  expect(flatBar?.shadowBlur).toBe(0);
  expect(typeof flatBar?.style).toBe("string");
});

test("#3385 style 42 applies shadow to line charts and shadow+gloss to pie slices", () => {
  const lineChart = resolveChartTheme(
    parseOoxmlChartXml(
      '<c:chartSpace><c:style val="42"/><c:chart><c:plotArea><c:lineChart><c:ser><c:val><c:v>2</c:v><c:v>6</c:v></c:val></c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>',
    ),
    THEME,
  );
  const lineRec = createRecordingCtx();
  renderOoxmlChartToCanvas(lineRec.ctx, lineChart, { x: 0, y: 0, width: 400, height: 250 });
  expect(lineRec.strokes.some((s) => s.shadowBlur > 0)).toBe(true);

  const pieChart = resolveChartTheme(
    parseOoxmlChartXml(
      '<c:chartSpace><c:style val="42"/><c:chart><c:plotArea><c:pieChart><c:ser><c:val><c:v>3</c:v><c:v>7</c:v></c:val></c:ser></c:pieChart></c:plotArea></c:chart></c:chartSpace>',
    ),
    THEME,
  );
  const pieRec = createRecordingCtx();
  renderOoxmlChartToCanvas(pieRec.ctx, pieChart, { x: 0, y: 0, width: 400, height: 250 });
  expect(pieRec.pathFills.length).toBe(2);
  expect(pieRec.pathFills.every((p) => p.shadowBlur > 0 && typeof p.style === "object")).toBe(true);
});

test("#3385 bar3DChart inherits built-in 3D walls/floor and honors explicit wall fills and noFill", () => {
  const make3D = (wallsXml: string, style = 42) =>
    resolveChartTheme(
      parseOoxmlChartXml(
        `<c:chartSpace><c:style val="${style}"/><c:chart><c:view3D/>${wallsXml}<c:plotArea><c:bar3DChart><c:ser><c:val><c:v>4</c:v></c:val></c:ser></c:bar3DChart></c:plotArea></c:chart></c:chartSpace>`,
      ),
      THEME,
    );

  const inherited = make3D("");
  expect(inherited.type).toBe("bar");
  expect(inherited.surface3D?.is3D).toBe(true);
  const recInherited = createRecordingCtx();
  renderOoxmlChartToCanvas(recInherited.ctx, inherited, { x: 0, y: 0, width: 400, height: 250 });
  // 3 wall polygons: backWall, sideWall, floor
  expect(recInherited.pathFills.slice(0, 3).map((p) => p.style)).toEqual([
    inherited.styleSurface?.walls3D?.backWall,
    inherited.styleSurface?.walls3D?.sideWall,
    inherited.styleSurface?.walls3D?.floor,
  ]);

  const overridden = make3D(
    '<c:backWall><c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr></c:backWall>' +
      "<c:sideWall><c:spPr><a:noFill/></c:spPr></c:sideWall>" +
      '<c:floor><c:spPr><a:solidFill><a:srgbClr val="11AA66"/></a:solidFill></c:spPr></c:floor>',
  );
  const recOverridden = createRecordingCtx();
  renderOoxmlChartToCanvas(recOverridden.ctx, overridden, { x: 0, y: 0, width: 400, height: 250 });
  // sideWall had noFill -> only backWall (#9f210c) and floor (#11aa66) are filled
  expect(recOverridden.pathFills.slice(0, 2).map((p) => p.style)).toEqual(["#9f210c", "#11aa66"]);
});
