import { expect, it } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { walkShapeTree } from "../../src/adapters/pptx/pptx-shapes.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2521 resolves a shared chart part against each PPTX slide theme", () => {
  const series =
    '<c:ser><c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr><c:val><c:numLit><c:pt idx="0"><c:v>6</c:v></c:pt></c:numLit></c:val></c:ser>';
  const chart = parseOoxmlChartXml(
    `<c:chartSpace><c:chart><c:plotArea><c:barChart>${series}</c:barChart></c:plotArea></c:chart></c:chartSpace>`,
  );
  if (!chart) throw new Error("Missing chart fixture");
  const frame =
    '<p:graphicFrame><a:graphic><a:graphicData><c:chart r:id="r1"/></a:graphicData></a:graphic></p:graphicFrame>';
  for (const color of ["C00000", "008700"]) {
    const result = walkShapeTree(frame, {
      rels: new Map([["r1", "ppt/charts/chart1.xml"]]),
      chartMap: new Map([["ppt/charts/chart1.xml", chart]]),
      theme: parseThemeColors(
        `<a:clrScheme><a:accent2><a:srgbClr val="${color}"/></a:accent2></a:clrScheme>`,
      ),
      slideNumber: 1,
    });
    expect(result.charts[0]?.chart.series[0]?.color?.toLowerCase()).toBe(`#${color.toLowerCase()}`);
  }
  expect(chart.series[0]?.color).toBeUndefined();
});
