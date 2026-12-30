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
    expect(written.map(([text]) => text)).toEqual(["1200", "30", "매출"]);
    for (const [, y] of written) expect(y).toBeGreaterThan(plot.y + plot.h + 15);
  });
});

describe("chart data table header and font #3733", () => {
  const written = (catAxis: object, font = "") => {
    const table = `<c:dTable>${font}<c:showKeys val="1"/></c:dTable>`;
    const full = {
      ...chart,
      catAxis,
      ...parseChartExtras("", `<c:barChart/>${table}`),
    } as OoxmlChart;
    const texts: string[] = [];
    let used = "";
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, key) => {
        if (key === "fillText") return (text: string) => texts.push(text);
        if (key === "measureText") return (text: string) => ({ width: text.length * 5 });
        return key in target ? target[key as string] : () => {};
      },
      set: (target, key, value) => {
        if (key === "font") used = String(value);
        return Reflect.set(target, key, value);
      },
    }) as unknown as CanvasRenderingContext2D;
    const plot = { x: 60, y: 20, w: 320, h: 150 };
    drawChartExtras(ctx, full, resolveChartCartesianPlan(full), plot, bounds);
    return { texts, used, space: chartExtrasSpace(full, bounds) };
  };

  it("does not repeat the names the category axis shows", () => {
    expect(written({}).texts).not.toContain("1월");
    expect(written({ deleted: true }).texts).toContain("1월");
  });

  it("uses the table's own font size", () => {
    const font = '<c:txPr><a:p><a:pPr><a:defRPr sz="1400" b="1"/></a:pPr></a:p></c:txPr>';
    const big = written({}, font);
    expect(big.used).toBe("700 14px system-ui, sans-serif");
    expect(big.space).toBeGreaterThan(written({}).space);
  });
});

describe("chart data table date system #4094", () => {
  it.each([
    { date1904: true, value: "1904-01-02" },
    { date1904: false, value: "1900-01-01" },
    { date1904: undefined, value: "1900-01-01" },
  ])("uses the chart epoch when date1904 is $date1904", ({ date1904, value }) => {
    const [series] = chart.series;
    if (!series) throw new Error("Expected a chart series.");
    const withTable = {
      ...chart,
      date1904,
      valAxis: { numFmt: "yyyy-mm-dd" },
      series: [
        { ...series, name: "Series date", values: [1], valueFormatCode: "yyyy-mm-dd" },
        { ...series, name: "Axis date", values: [1] },
        { ...series, name: "Units", values: [1], valueFormatCode: '0" units"' },
      ],
      ...parseChartExtras("", area),
    } as OoxmlChart;
    const texts: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get(target, key) {
        if (key === "fillText") return (text: string) => texts.push(text);
        if (key === "measureText") return (text: string) => ({ width: text.length * 5 });
        return key in target ? target[key as string] : () => {};
      },
    }) as unknown as CanvasRenderingContext2D;
    const plot = { x: 80, y: 20, w: 300, h: 150 };
    drawChartExtras(ctx, withTable, resolveChartCartesianPlan(withTable), plot, bounds);
    expect(texts).toEqual([value, "Series date", value, "Axis date", "1 units", "Units"]);
  });
});
