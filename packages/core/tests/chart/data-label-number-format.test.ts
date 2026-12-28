import { expect, test } from "vitest";
import { resolveChartPointLabel } from "../../src/adapters/office-chart/data-labels.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2714 distinguishes explicit and source-linked label formats at each point", () => {
  const settings = `<c:dLbls><c:numFmt formatCode='#,##0" items"' sourceLinked="0"/><c:showVal val="1"/>
    <c:dLbl><c:idx val="1"/><c:numFmt formatCode="0.00" sourceLinked="0"/></c:dLbl><c:dLbl><c:idx val="2"/><c:numFmt formatCode="0" sourceLinked="1"/></c:dLbl></c:dLbls>`;
  const chart = parseOoxmlChartXml(
    `<c:barChart>${settings}<c:ser><c:val><c:numLit><c:formatCode>0.0</c:formatCode><c:pt idx="0"><c:v>1500</c:v></c:pt><c:pt idx="1"><c:v>2500</c:v></c:pt><c:pt idx="2"><c:v>1200</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>`,
  );
  const s = chart.series[0];
  if (!s) throw new Error("Missing series");
  expect(
    s.values.map(
      (value, i) => resolveChartPointLabel(s, i, value, { seriesIndex: 0, fmt: "0.0" })?.text,
    ),
  ).toEqual(["1,500 items", "2500.00", "1200.0"]);
});
