import { describe, expect, it } from "vitest";
import { drawChartExtras, parseChartExtras } from "../../src/adapters/office-chart/extras/index.js";
import { trendPoints } from "../../src/adapters/office-chart/extras/trend-fit.js";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import type { OoxmlChart } from "../../src/adapters/office-chart-parser.js";

const points = [
  [1, 3],
  [2, 5],
  [3, 7],
] as const;
const model = { order: 2, period: 2 };
const fit = (type: "linear" | "exp" | "log" | "poly" | "power" | "movingAvg", data = points) =>
  trendPoints({ ...model, type }, data, 1, 3);

describe("chart trendlines #3389", () => {
  it("fits each saved kind", () => {
    expect(fit("linear")).toEqual([
      [1, 3],
      [3, 7],
    ]);
    expect(fit("movingAvg")).toEqual([
      [2, 4],
      [3, 6],
    ]);
    const exp = fit("exp", [
      [1, 2],
      [2, 4],
      [3, 8],
    ]);
    expect(exp.at(-1)?.[1]).toBeCloseTo(8);
    const square = fit("poly", [
      [1, 1],
      [2, 4],
      [3, 9],
    ]);
    expect(square.at(-1)?.[1]).toBeCloseTo(9);
    expect(fit("power").at(-1)?.[1]).toBeGreaterThan(5);
    expect(fit("log").at(-1)?.[1]).toBeGreaterThan(5);
  });

  it("keeps a fixed intercept and draws nothing where a logarithm has no value", () => {
    const through = trendPoints({ ...model, type: "linear", intercept: 0 }, points, 0, 3);
    expect(through[0]?.[1]).toBe(0);
    expect(
      fit("exp", [
        [1, -1],
        [2, 1],
      ] as never),
    ).toEqual([]);
  });

  const plotArea = (trend: string) =>
    `<c:lineChart><c:ser><c:idx val="0"/><c:trendline>${trend}</c:trendline></c:ser></c:lineChart>`;
  const chart = {
    type: "line",
    series: [{ name: "s", index: 0, categories: ["a", "b", "c"], values: [1, 5, 3] }],
  } as OoxmlChart;

  it("reads the line of each series and strokes it inside the plot", () => {
    const extras = parseChartExtras(
      "",
      plotArea(
        '<c:spPr><a:ln w="38100"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></c:spPr><c:trendlineType val="linear"/>',
      ),
    ).extras;
    expect(extras).toMatchObject({ handled: ["trendline"], trendlines: { 0: [{ width: 3 }] } });
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, key) =>
        key in target
          ? target[key as string]
          : (...args: number[]) => calls.push(`${String(key)} ${args.length}`),
      set: (target, key, value) => {
        target[key as string] = value;
        if (key === "strokeStyle") calls.push(`color ${value}`);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    const plot = { x: 0, y: 0, w: 300, h: 100 };
    drawChartExtras(
      ctx,
      { ...chart, extras } as OoxmlChart,
      resolveChartCartesianPlan(chart),
      plot,
      {
        x: 0,
        y: 0,
        width: 300,
        height: 100,
      },
    );
    expect(calls).toContain("color #ff0000");
    expect(calls).toContain("clip 0");
    expect(calls).toContain("stroke 0");
  });

  // Charts without trendlines parse to nothing new.
  it("adds nothing to an ordinary chart", () => {
    expect(
      parseChartExtras("", '<c:lineChart><c:ser><c:idx val="0"/></c:ser></c:lineChart>'),
    ).toEqual({});
  });
});

describe("trendline labels #3730", () => {
  const points = [
    [1, 3],
    [2, 5],
    [3, 7],
  ] as const;

  it("reads the name and switches, and writes the equation and R²", async () => {
    const { parseTrendlines } = await import("../../src/adapters/office-chart/extras/trendline.js");
    const { trendSummary } = await import("../../src/adapters/office-chart/extras/trend-fit.js");
    const [trend] = parseTrendlines(
      '<c:trendline><c:name>추세 &amp; 예측</c:name><c:trendlineType val="linear"/><c:dispEq val="1"/><c:dispRSqr val="1"/></c:trendline>',
    );
    expect(trend).toMatchObject({ name: "추세 & 예측", showEquation: true, showR2: true });
    expect(trendSummary(trend as never, points)).toEqual({
      equation: "y = 2x + 1",
      r2: "R² = 1",
    });
  });

  it("leaves a plain trendline without a label", async () => {
    const { parseTrendlines } = await import("../../src/adapters/office-chart/extras/trendline.js");
    const [trend] = parseTrendlines(
      '<c:trendline><c:trendlineType val="linear"/><c:dispEq val="0"/></c:trendline>',
    );
    expect(trend).not.toHaveProperty("showEquation");
    expect(trend).not.toHaveProperty("name");
  });
});
