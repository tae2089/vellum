import { expect, test } from "vitest";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const series = (name: string, order: string, value: number) =>
  `<c:ser><c:order val="${order}"/><c:tx><c:v>${name}</c:v></c:tx><c:val><c:v>${value}</c:v></c:val></c:ser>`;

test("#2707 orders data and legend by c:order, preserving file order for ties", () => {
  const chart = parseOoxmlChartXml(
    `<c:barChart>${series("Earlier in XML", "2", 10)}${series("First", "0", 20)}${series("Also zero", "0", 5)}</c:barChart>`,
  );
  expect(chart.series.map((s) => s.values[0])).toEqual([20, 5, 10]);
  expect(resolveLegendItems(chart).map(({ label }) => label)).toEqual([
    "First",
    "Also zero",
    "Earlier in XML",
  ]);
});
