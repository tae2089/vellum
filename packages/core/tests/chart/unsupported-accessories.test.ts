import { expect, test } from "vitest";
import { chartNotice } from "../../src/adapters/office-chart/plot-support.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2518 reports chart accessories and does not inherit the trendline stroke", () => {
  const xml =
    '<c:plotArea><c:lineChart><c:ser><c:trendline><c:spPr><a:ln><a:solidFill><a:srgbClr val="FF3300"/></a:solidFill></a:ln></c:spPr></c:trendline><c:val><c:v>1</c:v></c:val></c:ser><c:upDownBars/></c:lineChart><c:dTable/></c:plotArea>';
  const chart = parseOoxmlChartXml(xml);
  expect(chart.series[0]?.color).toBeUndefined();
  expect(chartNotice(chart)).toBe(
    "Unsupported chart features: trendline, up/down bars, data table",
  );
});
