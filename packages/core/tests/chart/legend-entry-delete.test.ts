import { expect, test } from "vitest";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const series = (id: number, name: string) =>
  `<c:ser><c:idx val="${id}"/><c:tx><c:v>${name}</c:v></c:tx><c:val><c:v>5</c:v></c:val></c:ser>`;
const plot = `<c:plotArea><c:barChart>${series(5, "Keep")}${series(42, "Hide")}</c:barChart></c:plotArea>`;
const removed = '<c:legendEntry><c:idx val="42"/><c:delete val="1"/></c:legendEntry>';

test("#2514 suppresses only the deleted legend entry and keeps its series data", () => {
  const chart = parseOoxmlChartXml(`<c:chart>${plot}<c:legend>${removed}</c:legend></c:chart>`);
  expect(chart.series).toHaveLength(2);
  expect(resolveLegendItems(chart).map(({ label }) => label)).toEqual(["Keep"]);
  const hidden = parseOoxmlChartXml(
    `<c:chart>${plot}<c:legend>${removed}<c:delete val="1"/></c:legend></c:chart>`,
  );
  expect(hidden.showLegend).toBe(false);
});

test("#2514 indexes pie entries by the data point", () => {
  const chart = parseOoxmlChartXml(
    '<c:chart><c:plotArea><c:pieChart><c:ser><c:cat><c:v>A</c:v><c:v>B</c:v></c:cat><c:val><c:v>1</c:v><c:v>2</c:v></c:val></c:ser></c:pieChart></c:plotArea><c:legend><c:legendEntry><c:idx val="0"/><c:delete val="true"/></c:legendEntry></c:legend></c:chart>',
  );
  expect(resolveLegendItems(chart).map(({ label }) => label)).toEqual(["B"]);
});
