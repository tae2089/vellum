import { expect, test } from "vitest";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2708 numbers unnamed legend entries in plot order and preserves authored names", () => {
  const series = (title: string) => `<c:ser>${title}<c:val><c:v>2</c:v></c:val></c:ser>`;
  const chart = parseOoxmlChartXml(
    `<c:barChart>${series("")}${series("<c:tx><c:v>   </c:v></c:tx>")}${series("<c:tx><c:v>Series</c:v></c:tx>")}</c:barChart>`,
  );
  expect(resolveLegendItems(chart).map((item) => item.label)).toEqual([
    "Series 1",
    "Series 2",
    "Series",
  ]);
});
