import { describe, expect, it } from "vitest";
import { errorRange, parseErrorBars } from "../../src/adapters/office-chart/extras/error-bars.js";
import { parseChartExtras } from "../../src/adapters/office-chart/extras/index.js";

const bar = (inner: string) => parseErrorBars(`<c:errBars>${inner}</c:errBars>`)[0];
const values = [10, 20, 30];

describe("chart error bars #3392", () => {
  it("reaches by the saved kind and side", () => {
    const fixed = bar('<c:errBarType val="both"/><c:errValType val="fixedVal"/><c:val val="2"/>');
    expect(errorRange(fixed as never, values, 1)).toEqual({ center: 20, low: 18, high: 22 });
    const percent = bar(
      '<c:errBarType val="plus"/><c:errValType val="percentage"/><c:val val="10"/>',
    );
    expect(errorRange(percent as never, values, 2)).toEqual({ center: 30, low: 30, high: 33 });
    const spread = bar('<c:errValType val="stdDev"/><c:val val="1"/>');
    expect(errorRange(spread as never, values, 0)).toEqual({ center: 20, low: 10, high: 30 });
    const own = bar(
      '<c:errValType val="cust"/><c:plus><c:numLit><c:pt idx="0"><c:v>5</c:v></c:pt></c:numLit></c:plus><c:minus><c:numRef><c:numCache><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:minus>',
    );
    expect(errorRange(own as never, values, 0)).toEqual({ center: 10, low: 9, high: 15 });
  });

  it("removes the notice only for bars it draws", () => {
    const area = (dir: string) =>
      `<c:barChart><c:ser><c:idx val="0"/><c:errBars><c:errDir val="${dir}"/></c:errBars></c:ser></c:barChart>`;
    expect(parseChartExtras("", area("y")).extras?.handled).toEqual(["error bars"]);
    expect(parseChartExtras("", area("x"))).toEqual({});
  });
});

describe("chart error bar placement #3392", () => {
  it("stands on the tip of each bar, not on its base", async () => {
    const { resolveChartCartesianPlan } = await import(
      "../../src/adapters/office-chart-geometry.js"
    );
    const { seriesGeometry } = await import(
      "../../src/adapters/office-chart/extras/series-geometry.js"
    );
    const series = { name: "s", index: 0, categories: ["a", "b"], values: [10, 20] };
    for (const barDir of ["col", "bar"]) {
      const chart = { type: "bar", barDir, series: [series] } as never;
      const plan = resolveChartCartesianPlan(chart);
      const geometry = seriesGeometry(chart, plan, { x: 0, y: 0, w: 200, h: 100 }, 0);
      expect(geometry?.tip(0)).toBeCloseTo(geometry?.value(10) ?? -1);
      expect(geometry?.tip(1)).toBeCloseTo(geometry?.value(20) ?? -1);
    }
  });
});
