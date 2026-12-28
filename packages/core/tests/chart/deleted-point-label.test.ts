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

test("#2909 removing a rich-field label does not suppress or leak neighboring placeholders", () => {
  const rich =
    '<c:tx><c:rich><a:p><a:r><a:t>V: </a:t></a:r><a:fld type="VALUE"><a:t>[VALUE]</a:t></a:fld></a:p></c:rich></c:tx>';
  const chart = parseOoxmlChartXml(
    `<c:barChart><c:dLbls><c:showVal val="1"/><c:dLbl><c:idx val="0"/>${rich}</c:dLbl><c:dLbl><c:idx val="1"/><c:delete val="1"/>${rich}</c:dLbl></c:dLbls><c:ser><c:val><c:v>4</c:v><c:v>1</c:v><c:v>3</c:v></c:val></c:ser></c:barChart>`,
  );
  const series = chart.series[0];
  if (!series) throw new Error("Missing series");
  expect(
    series.values.map((v, i) => resolveChartPointLabel(series, i, v, { seriesIndex: 0 })?.text),
  ).toEqual(["V: 4", undefined, "3"]);
});
