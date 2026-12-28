import { decodeXmlEntities } from "../../xml-entities.js";
import { formatChartCategory, formatChartNumber } from "../office-chart-format.js";
import type { OoxmlChartSeries } from "../office-chart-parser.js";
import { extractAllTagBodies, matchBalancedTags } from "../office-xml-balance.js";
import { parseUnsignedChartVal } from "./series-order.js";

const POSITIONS = ["bestFit", "b", "ctr", "inBase", "inEnd", "l", "outEnd", "r", "t"] as const;
export type DataLabelPosition = (typeof POSITIONS)[number];

interface LabelSettings {
  showVal?: boolean;
  showCatName?: boolean;
  showSerName?: boolean;
  deleted?: boolean;
  position?: DataLabelPosition;
  text?: string;
  separator?: string;
}

export interface ChartDataLabels {
  defaults: LabelSettings;
  points: Record<number, LabelSettings>;
}

function flag(attrs: string | undefined): boolean | undefined {
  if (attrs === undefined) return undefined;
  const value = /\bval\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1];
  if (value === undefined || value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

function readLabelSettings(xml: string, group: boolean): LabelSettings {
  const tags = matchBalancedTags(xml, [
    "c:dLbl",
    "c:showVal",
    "c:showCatName",
    "c:showSerName",
    "c:dLblPos",
    "c:delete",
    "c:tx",
    "c:separator",
    "c:extLst",
  ]);
  const attrs = (tag: string) => tags.find((node) => node.tag === tag)?.attrs;
  const positionRaw = /\bval\s*=\s*["']([^"']+)["']/.exec(attrs("c:dLblPos") ?? "")?.[1];
  const position = POSITIONS.find((p) => p === positionRaw);
  const showVal = flag(attrs("c:showVal"));
  const showCatName = flag(attrs("c:showCatName"));
  const showSerName = flag(attrs("c:showSerName"));
  const deleted = group ? flag(attrs("c:delete")) : undefined;
  const txBody = tags.find((node) => node.tag === "c:tx")?.body ?? "";
  const rawText =
    extractAllTagBodies(txBody, "a:t").join("") || extractAllTagBodies(txBody, "c:v")[0];
  const separator = tags.find((node) => node.tag === "c:separator")?.body;
  return {
    ...(position ? { position } : {}),
    ...(showVal !== undefined ? { showVal } : {}),
    ...(showCatName !== undefined ? { showCatName } : {}),
    ...(showSerName !== undefined ? { showSerName } : {}),
    ...(deleted !== undefined ? { deleted } : {}),
    ...(rawText !== undefined ? { text: decodeXmlEntities(rawText) } : {}),
    ...(separator !== undefined ? { separator: decodeXmlEntities(separator) } : {}),
  };
}

export function parseChartDataLabels(xml: string): ChartDataLabels | undefined {
  const group = matchBalancedTags(xml, ["c:dLbls", "c:ser", "c:dPt", "c:extLst"]).find(
    (n) => n.tag === "c:dLbls",
  );
  if (!group) return undefined;
  const points: Record<number, LabelSettings> = {};
  for (const point of matchBalancedTags(group.body, ["c:dLbl", "c:extLst"])) {
    if (point.tag !== "c:dLbl") continue;
    const index = parseUnsignedChartVal(matchBalancedTags(point.body, ["c:idx"])[0]?.attrs ?? "");
    if (index !== undefined && index <= 10000) points[index] = readLabelSettings(point.body, false);
  }
  return { defaults: readLabelSettings(group.body, true), points };
}

export function mergeChartDataLabels(
  base: ChartDataLabels | undefined,
  own: ChartDataLabels | undefined,
): ChartDataLabels | undefined {
  if (!base || !own) return own ?? base;
  const points = { ...base.points };
  for (const [index, settings] of Object.entries(own.points)) {
    const key = Number(index);
    points[key] = { ...points[key], ...settings };
  }
  return { defaults: { ...base.defaults, ...own.defaults }, points };
}

export interface ChartPointLabel {
  text: string;
  position: DataLabelPosition | undefined;
}

export function resolveChartPointLabel(
  series: OoxmlChartSeries,
  index: number,
  value: number,
  options: {
    fmt?: string | undefined;
    percentStacked?: boolean;
    seriesIndex: number;
    date1904?: boolean | undefined;
  },
): ChartPointLabel | undefined {
  const settings = { ...series.dataLabels?.defaults, ...series.dataLabels?.points[index] };
  if (settings.deleted) return undefined;
  const parts = [];
  if (settings.showSerName) parts.push(series.name || `Series ${options.seriesIndex + 1}`);
  const category = series.categories[index];
  if (settings.showCatName && category)
    parts.push(formatChartCategory(category, series.categoryFormatCode, options.date1904));
  if (settings.showVal ?? series.showVal) {
    parts.push(
      formatChartNumber(value, options.fmt, {
        percentStacked: options.percentStacked ?? false,
        date1904: options.date1904,
      }),
    );
  }
  const text = settings.text ?? parts.join(settings.separator ?? ", ");
  return text ? { text, position: settings.position } : undefined;
}
