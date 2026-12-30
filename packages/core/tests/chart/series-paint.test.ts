import { expect, test } from "vitest";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import { extractSolidFillHex } from "../../src/adapters/office-chart-format.js";
import { resolveSeriesColor } from "../../src/adapters/office-chart-legend.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { resolveDrawingColor } from "../../src/adapters/pptx/pptx-theme.js";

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

test.each([
  ["navy", "#000080"],
  ["red", "#ff0000"],
  ["dkCyan", "#008b8b"],
])("#4104 shares the %s preset between shapes and chart series", (name, expected) => {
  const paint = `<a:solidFill><a:prstClr val="${name}"/></a:solidFill>`;
  const chart = parseOoxmlChartXml(`<c:barChart>${series(paint)}</c:barChart>`);

  expect(resolveDrawingColor(paint, new Map())).toBe(expected);
  expect(extractSolidFillHex(paint)).toBe(expected);
  expect(chart.series[0]?.color).toBe(expected);
});

test("#4104 preserves the explicit RGB and theme paths and leaves unknown presets to the palette", () => {
  const preset = '<a:prstClr val="navy"/>';
  const rgb = '<a:srgbClr val="12AB34"/>';
  expect(extractSolidFillHex(`<a:solidFill>${preset}${rgb}</a:solidFill>`)).toBe("#12ab34");

  const chart = parseOoxmlChartXml(
    `<c:barChart>${series('<a:solidFill><a:prstClr val="unknownColor"/></a:solidFill>')}
    ${series('<a:solidFill><a:schemeClr val="accent2"/></a:solidFill>')}</c:barChart>`,
  );
  expect(chart.series[0]?.color).toBeUndefined();
  expect(resolveSeriesColor(chart.series[0], 0)).toBe(resolveSeriesColor(undefined, 0));
  expect(resolveChartTheme(chart, new Map([["accent2", "#4b0082"]])).series[1]?.color).toBe(
    "#4b0082",
  );
});
