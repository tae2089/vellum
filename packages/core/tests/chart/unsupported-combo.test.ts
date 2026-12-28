import { expect, test } from "vitest";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test.each([
  ["<c:barChart>", "barChart", "areaChart"],
  ["<c:lineChart>", "lineChart", "scatterChart"],
  ['<c:barChart><c:barDir val="bar"/>', "barChart", "lineChart"],
])(
  "#2921 keeps the supported part of %s and reports the omitted plot",
  (opening, primary, omitted) => {
    const series = (name: string) =>
      `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:val><c:v>2</c:v></c:val></c:ser>`;
    const chart = parseOoxmlChartXml(
      `<c:chart><c:plotArea><c:${omitted}>${series("Omitted")}</c:${omitted}>${opening}${series("Kept")}</c:${primary}></c:plotArea><c:legend/></c:chart>`,
    );
    expect(chart.omittedPlots).toEqual([omitted]);
    expect(resolveLegendItems(chart).map(({ label }) => label)).toEqual(["Kept"]);
  },
);
