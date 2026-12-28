import { expect, test } from "vitest";
import {
  computeBarGroupGeometry,
  computePieGeometry,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const area = { x: 0, y: 0, w: 400, h: 240 };
test("#2532 applies wide bar gaps, outline, and chart surface defaults", () => {
  const chart = parseOoxmlChartXml(
    '<c:chartSpace><c:chart><c:plotArea><c:barChart><c:gapWidth val="500"/><c:ser><c:spPr><a:solidFill><a:srgbClr val="FF0080"/></a:solidFill><a:ln w="25400"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></c:spPr><c:val><c:v>5</c:v><c:v>8</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart><c:spPr><a:solidFill><a:srgbClr val="223344"/></a:solidFill></c:spPr><c:txPr><a:p><a:pPr><a:defRPr sz="1600" b="1"><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr></c:chartSpace>',
  );
  const plan = resolveChartCartesianPlan(chart);
  const bar = computeBarGroupGeometry(
    plan.primaryBars,
    plan.primaryRange,
    area,
    false,
    false,
    false,
  ).bars[0];
  expect(bar).toMatchObject({ strokeColor: "#000000", strokeWidth: 2 });
  expect(bar?.w).toBeCloseTo(200 / 6);
  expect(chart.frame?.fillColor).toBe("#223344");
  expect(chart.textAppearance).toMatchObject({ size: 16, bold: true, color: "#ffff00" });
});

test("#2532 applies per-point explosion over series defaults", () => {
  const chart = parseOoxmlChartXml(
    '<c:pieChart><c:ser><c:explosion val="20"/><c:dPt><c:idx val="1"/><c:explosion val="0"/></c:dPt><c:val><c:v>2</c:v><c:v>2</c:v></c:val></c:ser></c:pieChart>',
  );
  const geometry = computePieGeometry(chart, area);
  expect(geometry?.slices[0]?.offsetX).toBeGreaterThan(0);
  expect(geometry?.slices[1]?.offsetX).toBeCloseTo(0);
});
