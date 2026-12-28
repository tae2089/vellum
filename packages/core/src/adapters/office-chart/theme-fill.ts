import { extractSolidFillHex } from "../office-chart-format.js";
import type { OoxmlChart, OoxmlChartSeries } from "../office-chart-parser.js";
import { matchBalancedTags } from "../office-xml-balance.js";

type SeriesPaint = Pick<OoxmlChartSeries, "color" | "schemeColor" | "noFill">;

function readColor(xml: string): SeriesPaint | undefined {
  const color = extractSolidFillHex(xml);
  if (color) return { color };
  const schemeColor = /<a:schemeClr\b[^>]*\bval\s*=\s*["']([a-z][a-z0-9]*)["']/i.exec(xml)?.[1];
  return schemeColor ? { schemeColor } : undefined;
}

function readFill(xml: string): SeriesPaint | undefined {
  const child = matchBalancedTags(xml, [
    "a:solidFill",
    "a:noFill",
    "a:gradFill",
    "a:pattFill",
    "a:ln",
  ]).find((node) => node.tag !== "a:ln");
  if (!child) return undefined;
  switch (child.tag) {
    case "a:noFill":
      return { noFill: true };
    case "a:gradFill": {
      const first = matchBalancedTags(child.body, ["a:gs"])[0];
      return first ? readColor(first.body) : undefined;
    }
    case "a:pattFill": {
      const foreground = matchBalancedTags(child.body, ["a:fgClr"])[0]?.body ?? "";
      const background = matchBalancedTags(child.body, ["a:bgClr"])[0]?.body ?? "";
      return readColor(foreground) ?? readColor(background);
    }
    default:
      return readColor(child.body);
  }
}

export function parseChartSeriesPaint(xml: string, preferLine: boolean): SeriesPaint {
  const direct = matchBalancedTags(xml, ["c:spPr", "c:dPt", "c:marker", "c:dLbls"]).find(
    (n) => n.tag === "c:spPr",
  );
  if (!direct) return {};
  const line = matchBalancedTags(direct.body, ["a:ln"])[0]?.body ?? "";
  const fill = readFill(direct.body);
  const stroke = readFill(line);
  return (preferLine ? (stroke ?? fill) : (fill ?? stroke)) ?? {};
}

/** Office's invert-if-negative default fill is white, unless a solid color was saved. */
export function parseChartNegativeFill(xml: string): Pick<OoxmlChartSeries, "negativeFillColor"> {
  const toggle = matchBalancedTags(xml, ["c:invertIfNegative", "c:dPt", "c:extLst"]).find(
    (n) => n.tag === "c:invertIfNegative",
  );
  if (!toggle || /\bval\s*=\s*["'](?:0|false)["']/.test(toggle.attrs)) return {};
  const override = matchBalancedTags(xml, ["c14:invertSolidFillFmt"])[0];
  const color = extractSolidFillHex(override?.body);
  return { negativeFillColor: color ?? "#ffffff" };
}

/** Resolves series scheme colors in the owning slide/workbook, without mutating shared chart parts. */
export function resolveChartTheme(
  chart: OoxmlChart,
  theme: ReadonlyMap<string, string>,
): OoxmlChart {
  if (!chart.series.some((series) => series.schemeColor !== undefined || series.varyColors))
    return chart;
  const pointPalette = Array.from({ length: 6 }, (_, i) => theme.get(`accent${i + 1}`));
  return {
    ...chart,
    series: chart.series.map((series) => {
      const color = series.schemeColor ? theme.get(series.schemeColor) : undefined;
      return {
        ...series,
        ...(color ? { color } : {}),
        ...(series.varyColors ? { pointPalette } : {}),
      };
    }),
  };
}
