import { expect, test } from "vitest";
import { resolveChartPointLabel } from "../../src/adapters/office-chart/data-labels.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2692 uses cached cell values and respects disabled point settings", () => {
  const names =
    '<c:extLst><c:ext><c15:datalabelsRange><c15:dlblRangeCache><c:pt idx="0"><c:v>Quarter one</c:v></c:pt><c:pt idx="1"><c:v>Not shown</c:v></c:pt><c:pt idx="2"><c:v>Quarter three</c:v></c:pt></c15:dlblRangeCache></c15:datalabelsRange></c:ext></c:extLst>';
  const labels =
    '<c:dLbls><c:extLst><c:ext><c15:showDataLabelsRange val="1"/></c:ext></c:extLst><c:dLbl><c:idx val="1"/><c:extLst><c:ext><c15:showDataLabelsRange val="0"/></c:ext></c:extLst></c:dLbl></c:dLbls>';
  const chart = parseOoxmlChartXml(
    `<c:barChart>${labels}<c:ser><c:val><c:v>3</c:v><c:v>2</c:v><c:v>4</c:v></c:val>${names}</c:ser></c:barChart>`,
  );
  const series = chart.series[0];
  if (!series) throw new Error("Missing series");
  expect(
    series.values.map(
      (value, i) => resolveChartPointLabel(series, i, value, { seriesIndex: 0 })?.text,
    ),
  ).toEqual(["Quarter one", undefined, "Quarter three"]);
});
