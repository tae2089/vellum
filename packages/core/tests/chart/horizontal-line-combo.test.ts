import { expect, test } from "vitest";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

const paint = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const bar = `<c:barChart><c:barDir val="bar"/><c:ser><c:idx val="0"/><c:order val="0"/><c:spPr>${paint("FF0080")}</c:spPr><c:val><c:v>2</c:v><c:v>4</c:v></c:val></c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>`;
const line = `<c:lineChart><c:ser><c:idx val="1"/><c:order val="1"/><c:spPr><a:ln>${paint("008844")}</a:ln></c:spPr><c:val><c:v>30</c:v><c:v>60</c:v></c:val></c:ser><c:axId val="3"/><c:axId val="4"/></c:lineChart>`;
const axes =
  '<c:valAx><c:axId val="4"/><c:axPos val="r"/><c:scaling><c:min val="10"/><c:max val="70"/></c:scaling></c:valAx><c:valAx><c:axId val="2"/><c:axPos val="b"/><c:scaling><c:min val="0"/><c:max val="5"/></c:scaling></c:valAx>';

test.each([bar + line, line + bar])(
  "#2921 keeps a horizontal bar and an independently scaled line in either plot order",
  (plot) => {
    const chart = parseOoxmlChartXml(`<c:chart><c:plotArea>${plot}${axes}</c:plotArea></c:chart>`);
    const fallback = resolveChartCartesianPlan(chart);
    expect(fallback.horizontal).toBe(false);
    expect(fallback.primaryBars).toHaveLength(1);
    expect(fallback.secondaryLines).toHaveLength(1);
    const fills: number[][] = [];
    const linePoints: number[][] = [];
    const labels: Array<{ text: string; x: number }> = [];
    const ctx = {
      fillStyle: "",
      strokeStyle: "",
      save() {},
      restore() {},
      beginPath() {},
      strokeRect() {},
      stroke() {},
      arc() {},
      fill() {},
      fillRect(_x: number, _y: number, w: number, h: number) {
        if (this.fillStyle === "#ff0080") fills.push([w, h]);
      },
      moveTo(x: number, y: number) {
        if (this.strokeStyle === "#008844") linePoints.push([x, y]);
      },
      lineTo(x: number, y: number) {
        if (this.strokeStyle === "#008844") linePoints.push([x, y]);
      },
      fillText(text: string, x: number) {
        labels.push({ text, x });
      },
      measureText: (text: string) => ({ width: text.length * 6 }),
    };
    renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
      x: 0,
      y: 0,
      width: 500,
      height: 300,
    });
    expect(fills).toHaveLength(2);
    expect(fills[1]?.[0]).toBeCloseTo((fills[0]?.[0] ?? 0) * 2);
    expect(fills[1]?.[0] ?? 0).toBeGreaterThan(fills[1]?.[1] ?? 0);
    expect(linePoints).toHaveLength(2);
    expect(linePoints[1]?.[0]).toBeGreaterThan(linePoints[0]?.[0] ?? 0);
    expect(linePoints[1]?.[1]).toBeLessThan(linePoints[0]?.[1] ?? 0);
    expect(labels.find(({ text }) => text === "70")?.x).toBeGreaterThan(400);
    expect(labels.some(({ text }) => text.startsWith("Unsupported"))).toBe(false);
  },
);
