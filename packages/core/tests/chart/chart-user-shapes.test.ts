import { expect, test } from "vitest";
import { chartNotice } from "../../src/adapters/office-chart/plot-support.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2577 reports attached chart drawings without dropping plot data", () => {
  const xml =
    '<c:chartSpace><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:v>5</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart><c:userShapes r:id="rId1"/></c:chartSpace>';
  const chart = parseOoxmlChartXml(xml);
  expect(chart.series[0]?.values).toEqual([5]);
  expect(chartNotice(chart)).toContain("user shapes");
});
