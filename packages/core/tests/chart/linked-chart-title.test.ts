import { expect, test } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2906 uses a linked chart title's string cache without reading the formula", () => {
  const chart = parseOoxmlChartXml(
    '<c:chart><c:title><c:tx><c:strRef><c:f>Sales!$B$2</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Revenue &amp; Cost</c:v></c:pt></c:strCache></c:strRef></c:tx></c:title><c:plotArea><c:barChart/><c:catAx><c:title><a:t>Not the chart title</a:t></c:title></c:catAx></c:plotArea></c:chart>',
  );
  expect(chart.title).toBe("Revenue & Cost");
});
