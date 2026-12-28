import { expect, test } from "vitest";
import { formatChartNumber } from "../../src/adapters/office-chart-format.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test.each([
  [5000, "[$₩-412]#,##0", "₩5,000"],
  [5000, '#,##0,"천"', "5천"],
  [5000000, "0.0E+00", "5.0E+06"],
  [0.5, "# ?/?", "1/2"],
  [0.5, "[h]:mm", "12:00"],
  [5000, '[>=3000]"높음";"낮음"', "높음"],
  [2000, '[>=3000]"높음";"낮음"', "낮음"],
] as const)("#2918 formats value %s with %s", (value, mask, expected) => {
  expect(formatChartNumber(value, mask)).toBe(expected);
  const chart = parseOoxmlChartXml(
    `<c:plotArea><c:barChart/><c:valAx><c:numFmt formatCode='${mask}'/></c:valAx></c:plotArea>`,
  );
  expect(chart.valAxis?.numFmt).toBe(mask);
});
