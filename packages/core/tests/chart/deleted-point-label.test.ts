import { expect, test } from "vitest";
import { resolveChartPointLabel } from "../../src/adapters/office-chart/data-labels.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2909 a point delete masks only the indexed label", () => {
  const chart = parseOoxmlChartXml(
    '<c:barChart><c:dLbls><c:dLbl><c:idx val="1"/><c:delete val="1"/></c:dLbl><c:showVal val="1"/></c:dLbls><c:ser><c:val><c:v>4</c:v><c:v>1</c:v><c:v>3</c:v><c:v>5</c:v></c:val></c:ser></c:barChart>',
  );
  const input = chart.series[0];
  if (!input) throw new Error("Missing series");
  expect(
    input.values.map(
      (value, i) => resolveChartPointLabel(input, i, value, { seriesIndex: 0 })?.text,
    ),
  ).toEqual(["4", undefined, "3", "5"]);
});
