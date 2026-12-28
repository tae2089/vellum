import { expect, test, vi } from "vitest";
import {
  chartExtrasSpace,
  drawChartExtras,
  parseChartExtras,
} from "../../src/adapters/office-chart/extras/index.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

vi.mock("../../src/adapters/office-chart/extras/index.js", () => ({
  chartExtrasSpace: vi.fn(() => 0),
  drawChartExtras: vi.fn(),
  parseChartExtras: vi.fn(() => ({})),
}));

const bounds = { x: 10, y: 20, width: 400, height: 300 };
const bar =
  "<c:chart><c:plotArea><c:barChart><c:ser><c:trendline/><c:val><c:v>3</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart>";

function paintChart(xml: string, reserve: number) {
  const trace: string[] = [];
  vi.mocked(chartExtrasSpace).mockReturnValue(reserve);
  vi.mocked(drawChartExtras).mockImplementation(() => {
    trace.push("extras");
  });
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    strokeRect() {},
    fillText() {},
    arc() {},
    closePath() {},
    fillRect() {
      trace.push("fill");
    },
    fill() {
      trace.push("fill");
    },
    measureText: () => ({ width: 8 }),
  } as unknown as CanvasRenderingContext2D;
  renderOoxmlChartToCanvas(ctx, parseOoxmlChartXml(xml), bounds);
  return trace;
}

test("#3389 extras that the parser handles are no longer listed as unsupported", () => {
  expect(parseOoxmlChartXml(bar).omittedFeatures).toEqual(["trendline"]);
  vi.mocked(parseChartExtras).mockReturnValueOnce({ extras: { handled: ["trendline"] } });
  expect(parseOoxmlChartXml(bar).omittedFeatures).toBeUndefined();
});

test("#3389 reserves below-plot space and calls extras after rendering the bar or pie", () => {
  expect(paintChart(bar, 0).at(-1)).toBe("extras");
  const normal = vi.mocked(drawChartExtras).mock.lastCall?.[3];
  expect(paintChart(bar, 22).at(-1)).toBe("extras");
  const padded = vi.mocked(drawChartExtras).mock.lastCall?.[3];
  expect(padded?.h).toBe((normal?.h ?? 0) - 22);
  expect(vi.mocked(drawChartExtras).mock.lastCall?.[4]).toEqual(bounds);
  expect(paintChart(bar.replaceAll("barChart", "pieChart"), 0).at(-1)).toBe("extras");
  expect(vi.mocked(drawChartExtras).mock.lastCall?.[2]).toBeUndefined();
});
