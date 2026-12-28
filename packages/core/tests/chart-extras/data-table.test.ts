import { describe, expect, it } from "vitest";
import {
  chartExtrasSpace,
  drawChartExtras,
  parseChartExtras,
} from "../../src/adapters/office-chart/extras/index.js";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import type { OoxmlChart } from "../../src/adapters/office-chart-parser.js";

const area =
  '<c:barChart/><c:dTable><c:showHorzBorder val="1"/><c:showVertBorder val="0"/><c:showOutline val="1"/><c:showKeys val="1"/></c:dTable>';
const chart = {
  type: "bar",
  series: [{ name: "매출", index: 0, categories: ["1월", "2월"], values: [1200, 30] }],
} as OoxmlChart;
const bounds = { x: 0, y: 0, width: 400, height: 240 };

describe("chart data table #3391", () => {
  it("is read with its borders and keys", () => {
    expect(parseChartExtras("", area).extras).toMatchObject({
      handled: ["data table"],
      dataTable: { horizontal: true, vertical: false, outline: true, keys: true },
    });
    expect(parseChartExtras("", "<c:barChart/>")).toEqual({});
  });

  it("takes room below the plot and writes categories, names and values there", () => {
    const withTable = { ...chart, ...parseChartExtras("", area) } as OoxmlChart;
    expect(chartExtrasSpace(withTable, bounds)).toBe(28);
    expect(chartExtrasSpace(chart, bounds)).toBe(0);
    const written: Array<[string, number]> = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, key) => {
        if (key === "fillText")
          return (text: string, _x: number, y: number) => written.push([text, y]);
        if (key === "measureText") return (text: string) => ({ width: text.length * 5 });
        return key in target ? target[key as string] : () => {};
      },
    }) as unknown as CanvasRenderingContext2D;
    const plot = { x: 40, y: 20, w: 340, h: 150 };
    drawChartExtras(ctx, withTable, resolveChartCartesianPlan(withTable), plot, bounds);
    expect(written.map(([text]) => text)).toEqual(["1월", "2월", "1200", "30", "매출"]);
    for (const [, y] of written) expect(y).toBeGreaterThan(plot.y + plot.h + 15);
  });
});
