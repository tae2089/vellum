import { expect, test } from "vitest";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const series = (color: string) =>
  `<c:ser><c:spPr><a:solidFill>${color}</a:solidFill></c:spPr><c:val><c:v>2</c:v></c:val></c:ser>`;
test("#3480 applies ordered DrawingML luminance to a document scheme color only", () => {
  const chart = parseOoxmlChartXml(
    `<c:barChart>${series('<a:schemeClr val="accent1"><a:lumMod val="40000"/><a:lumOff val="60%"/></a:schemeClr>')}${series('<a:schemeClr val="accent1"/>')}${series('<a:srgbClr val="ef7811"/>')}</c:barChart>`,
  );
  const theme = new Map([["accent1", "#204060"]]);
  expect(resolveChartTheme(chart, theme).series.map(({ color }) => color)).toEqual([
    "#8cb3d9",
    "#204060",
    "#ef7811",
  ]);
  expect(chart.series[0]?.color).toBeUndefined();
  expect(resolveChartTheme(chart, new Map()).series[0]?.color).toBeUndefined();
});

test("#3731 resolves the trendline scheme even when there is no series or frame theme paint", () => {
  const chart = parseOoxmlChartXml(
    '<c:lineChart><c:ser><c:val><c:v>2</c:v><c:v>8</c:v></c:val><c:trendline><c:spPr><a:ln><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></a:ln></c:spPr><c:trendlineType val="linear"/></c:trendline></c:ser></c:lineChart>',
  );
  const painted = resolveChartTheme(chart, new Map([["accent2", "#2b5782"]]));
  expect(painted.extras?.trendlines?.[0]?.[0]?.stroke?.color).toBe("#2b5782");
  expect(chart.extras?.trendlines?.[0]?.[0]?.stroke?.color).toBeUndefined();
});

test("#3480 line stroke scheme uses its own brightness, not a nested marker color", () => {
  const chart = parseOoxmlChartXml(
    '<c:lineChart><c:ser><c:spPr><a:ln><a:solidFill><a:schemeClr val="accent1"><a:lumOff val="60000"/><a:lumMod val="40000"/></a:schemeClr></a:solidFill></a:ln></c:spPr><c:marker><c:spPr><a:solidFill><a:schemeClr val="accent2"/></a:solidFill></c:spPr></c:marker><c:val><c:v>1</c:v></c:val></c:ser></c:lineChart>',
  );
  expect(
    resolveChartTheme(
      chart,
      new Map([
        ["accent1", "#204060"],
        ["accent2", "#ff0000"],
      ]),
    ).series[0]?.color,
  ).toBe("#2b5782");
});
