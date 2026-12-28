import { expect, test } from "vitest";
import { drawChartFrame, readChartFrame } from "../../src/adapters/office-chart/chart-frame.js";
import { PdfChartCanvas } from "../../src/adapters/office-chart/pdf-canvas.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

const gradient =
  '<c:spPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="3399DD"/></a:gs><a:gs pos="100000"><a:srgbClr val="FA5533"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill></c:spPr>';
const chart = parseOoxmlChartXml(
  `<c:chartSpace>${gradient}<c:chart><c:plotArea><c:barChart><c:ser><c:val><c:v>5</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
);

test("#3397 passes chart frame gradient colors and its vertical direction to the canvas", () => {
  const stops: Array<{ offset: number; color: string }> = [];
  const spans: number[][] = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    measureText: () => ({ width: 10 }),
    createLinearGradient(...coords: number[]) {
      spans.push(coords);
      return {
        addColorStop(offset: number, color: string) {
          stops.push({ offset, color });
        },
      };
    },
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 400,
    height: 250,
  });
  expect(spans[0]?.[0]).toBeCloseTo(spans[0]?.[2] ?? Infinity);
  expect(spans[0]?.[3]).toBeGreaterThan(240);
  expect(stops).toEqual([
    { offset: 0, color: "#3399dd" },
    { offset: 1, color: "#fa5533" },
  ]);
});

test.each(["circle", "rect"])(
  "#3750 PDF paints an off-center %s path gradient inside the rounded frame",
  (path) => {
    const fill = gradient.replace(
      /<a:lin[^>]+>/,
      `<a:path path="${path}"><a:fillToRect l="25000" r="75000" t="60000" b="40000"/></a:path>`,
    );
    const frame = readChartFrame(`<c:chartSpace><c:roundedCorners val="1"/>${fill}</c:chartSpace>`);
    const ops: string[] = [];
    const canvas = new PdfChartCanvas(ops, 300, (t) => ({ font: "/F1", literal: `(${t})` }));
    drawChartFrame(
      canvas as unknown as CanvasRenderingContext2D,
      { x: 20, y: 30, width: 400, height: 200 },
      frame,
    );
    expect(ops.some((line) => line.endsWith(" W n") && line.includes(" c"))).toBe(true);
    const fills = ops.filter((line) => line.endsWith(" f"));
    expect(new Set(fills.map((line) => line.split(" rg ")[0])).size).toBeGreaterThan(20);
    expect(fills.slice(1).every((line) => line.includes(" c ") === (path === "circle"))).toBe(true);
    const [, x, y] = / rg ([\d.]+) ([\d.]+) m/.exec(fills.at(-1) ?? "") ?? [];
    expect(Math.abs(Number(x) - 120)).toBeLessThan(3);
    expect(Math.abs(Number(y) - 150)).toBeLessThan(3);
  },
);

test("#3397 PDF canvas emits a clipped chart gradient with multiple colors", () => {
  const ops: string[] = [];
  const canvas = new PdfChartCanvas(ops, 700, (t) => ({ font: "/F1", literal: `(${t})` }));
  renderOoxmlChartToCanvas(canvas as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 400,
    height: 250,
  });
  expect(ops.some((line) => line.endsWith(" W n"))).toBe(true);
  const fills = new Set(
    ops.filter((line) => line.endsWith(" f")).map((line) => line.split(" rg ")[0]),
  );
  expect(fills.size).toBeGreaterThan(20);
});
