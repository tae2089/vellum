import { matchBalancedTags } from "../office-xml-balance.js";
import { readChartOutline } from "./chart-frame.js";
import type { OoxmlChartSeries, OoxmlChartType } from "./chart-types.js";
import { parseUnsignedChartVal } from "./series-order.js";

type SeriesDetail = Pick<OoxmlChartSeries, "barOutline" | "explosion" | "pointExplosions">;

function parseBarOutline(xml: string): SeriesDetail {
  const shape = matchBalancedTags(xml, [
    "c:spPr",
    "c:dPt",
    "c:dLbls",
    "c:errBars",
    "c:trendline",
    "c:extLst",
  ]).find(({ tag }) => tag === "c:spPr");
  const outline = readChartOutline(shape?.body ?? "");
  return outline ? { barOutline: outline } : {};
}

function readExplosion(attrs: string | undefined): number | undefined {
  const n = parseUnsignedChartVal(attrs ?? "");
  return n === undefined ? undefined : Math.min(400, n);
}

function parsePieExplosions(xml: string): SeriesDetail {
  const children = matchBalancedTags(xml, ["c:dPt", "c:explosion", "c:dLbls", "c:extLst"]);
  const explosion = readExplosion(children.find(({ tag }) => tag === "c:explosion")?.attrs);
  const pointExplosions: Record<number, number> = {};
  for (const { tag, body } of children) {
    if (tag !== "c:dPt") continue;
    const index = parseUnsignedChartVal(matchBalancedTags(body, ["c:idx"])[0]?.attrs ?? "");
    const value = readExplosion(matchBalancedTags(body, ["c:explosion"])[0]?.attrs);
    if (index !== undefined && index < 10000 && value !== undefined) pointExplosions[index] = value;
  }
  return {
    ...(explosion !== undefined ? { explosion } : {}),
    ...(Object.keys(pointExplosions).length ? { pointExplosions } : {}),
  };
}

export function parseChartSeriesAppearance(xml: string, type: OoxmlChartType): SeriesDetail {
  if (type === "bar") return parseBarOutline(xml);
  if (type === "pie") return parsePieExplosions(xml);
  return {};
}

export function parseBarGapWidth(xml: string, type: OoxmlChartType): number | undefined {
  if (type !== "bar") return undefined;
  const tag = matchBalancedTags(xml, ["c:ser", "c:gapWidth", "c:extLst"]).find(
    (node) => node.tag === "c:gapWidth",
  );
  const gap = parseUnsignedChartVal(tag?.attrs ?? "");
  return gap === undefined ? undefined : Math.min(500, gap);
}
