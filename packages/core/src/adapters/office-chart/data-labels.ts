import { decodeXmlEntities } from "../../xml-entities.js";
import {
  formatChartCategory,
  formatChartNumber,
  isPercentFormatCode,
} from "../office-chart-format.js";
import { parseChartNumFmt } from "../office-chart-meta.js";
import type { OoxmlChartSeries } from "../office-chart-parser.js";
import { extractAllTagBodies, matchBalancedTags } from "../office-xml-balance.js";
import {
  type LabelToken,
  parseLabelRangeCache,
  parseRichLabelTokens,
  renderLabelTokens,
} from "./label-fields.js";
import { parseUnsignedChartVal } from "./series-order.js";

const POSITIONS = ["bestFit", "b", "ctr", "inBase", "inEnd", "l", "outEnd", "r", "t"] as const;
export type DataLabelPosition = (typeof POSITIONS)[number];

interface LabelSettings {
  showVal?: boolean;
  showPercent?: boolean;
  showCellRange?: boolean;
  showCatName?: boolean;
  showSerName?: boolean;
  deleted?: boolean;
  position?: DataLabelPosition;
  text?: string | readonly LabelToken[];
  separator?: string;
  numberFormat?: string | null;
}

export interface ChartDataLabels {
  defaults: LabelSettings;
  points: Record<number, LabelSettings>;
  cellValues?: Record<number, string>;
}

function flag(attrs: string | undefined): boolean | undefined {
  if (attrs === undefined) return undefined;
  const value = /\bval\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1];
  if (value === undefined || value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

function readLabelNumberFormat(
  node: { full: string; attrs: string } | undefined,
): string | null | undefined {
  if (!node) return undefined;
  if (/\bsourceLinked\s*=\s*["'](?:1|true)["']/.test(node.attrs)) return null;
  return parseChartNumFmt(node.full, true);
}

function readLabelSettings(xml: string): LabelSettings {
  const tags = matchBalancedTags(xml, [
    "c:dLbl",
    "c:showVal",
    "c:showPercent",
    "c15:showDataLabelsRange",
    "c:showCatName",
    "c:showSerName",
    "c:dLblPos",
    "c:numFmt",
    "c:delete",
    "c:tx",
    "c:separator",
    "c:extLst",
  ]);
  const attrs = (tag: string) => tags.find((node) => node.tag === tag)?.attrs;
  const positionRaw = /\bval\s*=\s*["']([^"']+)["']/.exec(attrs("c:dLblPos") ?? "")?.[1];
  const position = POSITIONS.find((p) => p === positionRaw);
  const showVal = flag(attrs("c:showVal"));
  const showPercent = flag(attrs("c:showPercent"));
  const extensions = tags.find((node) => node.tag === "c:extLst")?.body ?? "";
  const rangeFlag =
    attrs("c15:showDataLabelsRange") ??
    matchBalancedTags(extensions, ["c15:showDataLabelsRange"])[0]?.attrs;
  const showCellRange = flag(rangeFlag);
  const showCatName = flag(attrs("c:showCatName"));
  const showSerName = flag(attrs("c:showSerName"));
  const deleted = flag(attrs("c:delete"));
  const txBody = tags.find((node) => node.tag === "c:tx")?.body ?? "";
  const rawText = extractAllTagBodies(txBody, "c:v")[0];
  const text =
    parseRichLabelTokens(txBody) ??
    (rawText !== undefined ? decodeXmlEntities(rawText) : undefined);
  const separator = tags.find((node) => node.tag === "c:separator")?.body;
  const numberFormat = readLabelNumberFormat(tags.find((node) => node.tag === "c:numFmt"));
  return {
    ...(position ? { position } : {}),
    ...(showVal !== undefined ? { showVal } : {}),
    ...(showPercent !== undefined ? { showPercent } : {}),
    ...(showCellRange !== undefined ? { showCellRange } : {}),
    ...(showCatName !== undefined ? { showCatName } : {}),
    ...(showSerName !== undefined ? { showSerName } : {}),
    ...(deleted !== undefined ? { deleted } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(separator !== undefined ? { separator: decodeXmlEntities(separator) } : {}),
    ...(numberFormat !== undefined ? { numberFormat } : {}),
  };
}

export function parseChartDataLabels(xml: string): ChartDataLabels | undefined {
  const group = matchBalancedTags(xml, ["c:dLbls", "c:ser", "c:dPt", "c:extLst"]).find(
    (n) => n.tag === "c:dLbls",
  );
  const cellValues = parseLabelRangeCache(xml);
  if (!group) return cellValues ? { defaults: {}, points: {}, cellValues } : undefined;
  const points: Record<number, LabelSettings> = {};
  for (const point of matchBalancedTags(group.body, ["c:dLbl", "c:extLst"])) {
    if (point.tag !== "c:dLbl") continue;
    const index = parseUnsignedChartVal(matchBalancedTags(point.body, ["c:idx"])[0]?.attrs ?? "");
    if (index !== undefined && index <= 10000) points[index] = readLabelSettings(point.body);
  }
  return { defaults: readLabelSettings(group.body), points, ...(cellValues ? { cellValues } : {}) };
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
  const cellValues = own.cellValues ?? base.cellValues;
  return {
    defaults: { ...base.defaults, ...own.defaults },
    points,
    ...(cellValues ? { cellValues } : {}),
  };
}

export interface ChartPointLabel {
  text: string;
  position: DataLabelPosition | undefined;
}

interface PointLabelOptions {
  fmt?: string | undefined;
  percentStacked?: boolean;
  percentage?: number | undefined;
  seriesIndex: number;
  date1904?: boolean | undefined;
}

function resolvePointFormat(
  series: OoxmlChartSeries,
  settings: LabelSettings,
  fallback?: string,
): string | undefined {
  return settings.numberFormat === null
    ? series.valueFormatCode
    : (settings.numberFormat ?? fallback);
}

function formattedPointValue(
  series: OoxmlChartSeries,
  value: number,
  settings: LabelSettings,
  options: PointLabelOptions,
): string {
  const format = resolvePointFormat(series, settings, options.fmt);
  return formatChartNumber(value, format, {
    percentStacked: options.percentStacked ?? false,
    date1904: options.date1904,
  });
}

function labelPercentage(
  value: number,
  options: PointLabelOptions,
  format: string | undefined,
): string {
  const ratio = options.percentage ?? (options.percentStacked ? value / 100 : undefined);
  return ratio === undefined
    ? ""
    : formatChartNumber(ratio, isPercentFormatCode(format) ? format : "0%");
}

function asPointLabel(
  text: string,
  position: DataLabelPosition | undefined,
): ChartPointLabel | undefined {
  return text ? { text, position } : undefined;
}

function regularLabelText(
  series: OoxmlChartSeries,
  value: number,
  settings: LabelSettings,
  options: PointLabelOptions,
  fields: {
    name: string;
    category: string;
    cell?: string | undefined;
    percentFmt?: string | undefined;
  },
): string {
  const parts = [];
  if (settings.showCellRange && fields.cell) parts.push(fields.cell);
  if (settings.showSerName) parts.push(fields.name);
  if (settings.showCatName && fields.category) parts.push(fields.category);
  if (settings.showVal ?? series.showVal)
    parts.push(formattedPointValue(series, value, settings, options));
  if (settings.showPercent) parts.push(labelPercentage(value, options, fields.percentFmt));
  return parts.filter(Boolean).join(settings.separator ?? ", ");
}

export function resolveChartPointLabel(
  series: OoxmlChartSeries,
  index: number,
  value: number,
  options: PointLabelOptions,
): ChartPointLabel | undefined {
  const settings = { ...series.dataLabels?.defaults, ...series.dataLabels?.points[index] };
  if (settings.deleted) return undefined;
  const name = series.name || `Series ${options.seriesIndex + 1}`;
  const category = formatChartCategory(
    series.categories[index] ?? "",
    series.categoryFormatCode,
    options.date1904,
  );
  const percentFormat = resolvePointFormat(series, settings, options.fmt);
  const cell = series.dataLabels?.cellValues?.[index];
  if (settings.text !== undefined) {
    const text =
      typeof settings.text === "string"
        ? settings.text
        : renderLabelTokens(settings.text, {
            category: category || String(index + 1),
            series: name,
            value: formattedPointValue(series, value, settings, options),
            percentage: labelPercentage(value, options, percentFormat) || undefined,
            cell: settings.showCellRange === false ? undefined : cell,
          });
    return asPointLabel(text, settings.position);
  }
  return asPointLabel(
    regularLabelText(series, value, settings, options, {
      name,
      category,
      cell,
      percentFmt: percentFormat,
    }),
    settings.position,
  );
}
