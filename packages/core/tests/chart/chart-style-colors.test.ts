import { expect, test } from "vitest";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import { resolveLegendItems } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2578 style 3 uses shades of accent 1 and leaves explicit series colors alone", () => {
  const chart = parseOoxmlChartXml(
    '<c:chartSpace><c:style val="3"/><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:v>1</c:v></c:val></c:ser><c:ser><c:val><c:v>3</c:v></c:val></c:ser><c:ser><c:spPr><a:solidFill><a:srgbClr val="11FF22"/></a:solidFill></c:spPr><c:val><c:v>2</c:v></c:val></c:ser></c:barChart></c:plotArea><c:legend/></c:chart></c:chartSpace>',
  );
  const themed = resolveChartTheme(
    chart,
    new Map([
      ["accent1", "#a04422"],
      ["accent2", "#33bb00"],
    ]),
  );
  const colors = resolveLegendItems(themed).map(({ color }) => color);
  expect(colors[0]).not.toBe(colors[1]);
  for (const color of colors.slice(0, 2))
    expect(Number.parseInt(color.slice(1, 3), 16)).toBeGreaterThan(
      Number.parseInt(color.slice(3, 5), 16),
    );
  expect(colors[2]).toBe("#11ff22");
});
