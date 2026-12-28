import { expect, test } from "vitest";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const series = (paint: string) =>
  `<c:ser><c:spPr>${paint}</c:spPr><c:val><c:v>4</c:v></c:val></c:ser>`;

test("#2521 retains transparent, scheme, gradient and pattern series paints", () => {
  const chart = parseOoxmlChartXml(
    `<c:barChart>${series("<a:noFill/>")}${series('<a:solidFill><a:schemeClr val="accent2"/></a:solidFill>')}${series('<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="17BB55"/></a:gs></a:gsLst></a:gradFill>')}${series('<a:pattFill><a:fgClr><a:srgbClr val="FFB000"/></a:fgClr><a:bgClr><a:srgbClr val="FFFF00"/></a:bgClr></a:pattFill>')}</c:barChart>`,
  );
  expect(chart.series[0]).toMatchObject({ noFill: true });
  expect(chart.series[1]).toMatchObject({ schemeColor: "accent2" });
  expect(chart.series[2]?.color).toBe("#17bb55");
  expect(chart.series[3]?.color).toBe("#ffb000");
  expect(resolveChartTheme(chart, new Map([["accent2", "#cd0000"]])).series[1]?.color).toBe(
    "#cd0000",
  );
  expect(resolveChartTheme(chart, new Map([["accent2", "#0043ff"]])).series[1]?.color).toBe(
    "#0043ff",
  );
  expect(chart.series[1]?.color).toBeUndefined();
});
