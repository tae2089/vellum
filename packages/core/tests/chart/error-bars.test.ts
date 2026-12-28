import { expect, test } from "vitest";
import { chartNotice } from "../../src/adapters/office-chart/plot-support.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2513 error-bar values before the series cache do not replace data", () => {
  const chart = parseOoxmlChartXml(
    '<c:barChart><c:ser><c:errBars><c:errDir val="x"/><c:errValType val="fixedVal"/><c:val val="1"/></c:errBars><c:val><c:numLit><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>',
  );
  expect(chart.series[0]?.values).toEqual([5, 8]);
  expect(chartNotice(chart)).toContain("error bars");
});
