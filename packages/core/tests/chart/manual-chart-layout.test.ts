import { expect, test } from "vitest";
import { planLegendPlacement } from "../../src/adapters/office-chart/legend-placement.js";
import { computeChartPlotRect } from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2580 manual chart layout uses chart-relative plot and legend positions", () => {
  const xml =
    '<c:chart><c:plotArea><c:layout><c:manualLayout><c:x val="0.15"/><c:y val="0.55"/><c:w val="0.5"/><c:h val="0.3"/></c:manualLayout></c:layout><c:barChart/></c:plotArea><c:legend><c:layout><c:manualLayout><c:x val="0.02"/><c:y val="0.02"/></c:manualLayout></c:layout></c:legend></c:chart>';
  const chart = parseOoxmlChartXml(xml);
  const bounds = { x: 40, y: 40, width: 500, height: 300 };
  expect(computeChartPlotRect(chart, bounds, false, false)).toEqual({
    x: 115,
    y: 205,
    w: 250,
    h: 90,
  });
  const ctx = {
    save() {},
    restore() {},
    measureText: (text: string) => ({ width: text.length * 5 }),
  } as unknown as CanvasRenderingContext2D;
  const legend = planLegendPlacement(
    ctx,
    chart,
    bounds,
    [{ label: "Series 1", color: "#ff0080" }],
    { padLeft: 36, padRight: 14 },
    0,
  );
  expect(legend.x).toBe(50);
  expect(legend.lastRowY).toBeLessThan(65);
});
