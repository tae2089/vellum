import { decodeXmlEntities } from "../xml-entities.js";
import {
  plotAxisBinding,
  readScatterXAxisIds,
  resolveOrthogonalValAxIds,
  resolveSecondaryValAxIds,
} from "./office-chart/axis-linkage.js";
import { readChartTitle, resolveChartTitle } from "./office-chart/chart-title.js";
import type { OoxmlChart, OoxmlChartSeries, OoxmlChartType } from "./office-chart/chart-types.js";
import { parseChartConnector } from "./office-chart/connector-lines.js";
import {
  type ChartDataLabels,
  mergeChartDataLabels,
  parseChartDataLabels,
} from "./office-chart/data-labels.js";
import { parseChartExtras } from "./office-chart/extras/index.js";
import { parseChartLineAppearance } from "./office-chart/line-appearance.js";
import { parseManualChartLayout } from "./office-chart/manual-layout.js";
import {
  horizontalComboPlots,
  selectSupportedChartPlots,
  unsupportedChartFeatures,
} from "./office-chart/plot-support.js";
import { parseScatterStyle } from "./office-chart/plots/scatter.js";
import { hasRenderableUpDownBars, parseUpDownBars } from "./office-chart/plots/up-down-bars.js";
import { parseBarGapWidth, parseChartSeriesAppearance } from "./office-chart/series-appearance.js";
import { parseSeriesOrdering, sortOrderedSeries } from "./office-chart/series-order.js";
import {
  applyDefaultChartStyle,
  parseChartNegativeFill,
  parseChartSeriesPaint,
} from "./office-chart/theme-fill.js";
import {
  extractFormatCode,
  parseChartAppearance,
  parseChartAxesMeta,
  parseLegendMeta,
  parseSeriesPointPaint,
  parseVaryColors,
} from "./office-chart-meta.js";
import { extractAllTagBodies, matchBalancedTags } from "./office-xml-balance.js";

export const OOXML_CHART_MAX_SERIES = 64;
export const OOXML_CHART_MAX_POINTS = 10_000;
export const OOXML_CHART_MAX_POINT_INDEX = 10_000;
export const OOXML_CHART_MAX_TOTAL_POINTS = 50_000;

export type {
  OoxmlChart,
  OoxmlChartAxis,
  OoxmlChartSeries,
  OoxmlChartType,
} from "./office-chart/chart-types.js";

class ChartLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChartLimitError";
  }
}

interface ChartParseBudget {
  seriesCount: number;
  totalPoints: number;
}

const CHART_PLOT_TAGS = [
  "c:barChart",
  "c:lineChart",
  "c:pieChart",
  "c:pie3DChart",
  "c:doughnutChart",
  "c:areaChart",
  "c:scatterChart",
  "c:bubbleChart",
  "c:radarChart",
] as const;

function extractFirstTagBody(xml: string, tag: string): string | undefined {
  return extractAllTagBodies(xml, tag)[0];
}

function mapPlotTagToType(tag: string): { type: OoxmlChartType; unsupported?: string } {
  if (tag === "c:barChart") return { type: "bar" };
  if (tag === "c:lineChart") return { type: "line" };
  if (tag === "c:areaChart") return { type: "area" };
  if (tag === "c:scatterChart") return { type: "scatter" };
  if (tag === "c:pieChart") return { type: "pie" };
  return { type: "unsupported", unsupported: tag.slice(2) };
}

function parsePointIndex(attrs: string, fallbackIdx: number): number {
  const idxAttr = /\bidx\s*=\s*["'](-?\d+)["']/.exec(attrs)?.[1];
  const idx = idxAttr !== undefined ? Number.parseInt(idxAttr, 10) : fallbackIdx;
  if (!Number.isSafeInteger(idx) || idx < 0 || idx >= OOXML_CHART_MAX_POINT_INDEX) {
    throw new ChartLimitError(
      `Chart data point index ${idxAttr ?? fallbackIdx} exceeds limit (0..${OOXML_CHART_MAX_POINT_INDEX - 1}).`,
    );
  }
  return idx;
}

function trackChartPoints(count: number, budget: ChartParseBudget): void {
  if (count > OOXML_CHART_MAX_POINTS) {
    throw new ChartLimitError(
      `Chart series point count ${count} exceeds limit (${OOXML_CHART_MAX_POINTS}).`,
    );
  }
  budget.totalPoints += count;
  if (budget.totalPoints > OOXML_CHART_MAX_TOTAL_POINTS) {
    throw new ChartLimitError(
      `Chart total point count exceeds limit (${OOXML_CHART_MAX_TOTAL_POINTS}).`,
    );
  }
}

function extractIndexedPoints<T>(
  block: string | undefined,
  parseVal: (raw: string) => T,
  emptyVal: T,
  budget: ChartParseBudget,
): T[] {
  if (!block) return [];
  const ptTags = matchBalancedTags(block, ["c:pt"]);
  if (ptTags.length === 0) {
    const rawValues = extractAllTagBodies(block, "c:v");
    trackChartPoints(rawValues.length, budget);
    return rawValues.map((raw) => parseVal(raw.trim()));
  }
  trackChartPoints(ptTags.length, budget);
  let maxIdx = -1;
  for (let i = 0; i < ptTags.length; i++) {
    const pt = ptTags[i];
    if (!pt) continue;
    const idx = parsePointIndex(pt.attrs, i);
    if (idx > maxIdx) maxIdx = idx;
  }
  const out = new Array<T>(maxIdx + 1).fill(emptyVal);
  for (let i = 0; i < ptTags.length; i++) {
    const pt = ptTags[i];
    if (!pt) continue;
    const idx = parsePointIndex(pt.attrs, i);
    const raw = extractFirstTagBody(pt.body, "c:v")?.trim() ?? "";
    out[idx] = parseVal(raw);
  }
  return out;
}

function extractNumericPoints(block: string | undefined, budget: ChartParseBudget): number[] {
  return extractIndexedPoints(
    block,
    (raw) => {
      const n = Number.parseFloat(raw);
      return Number.isFinite(n) ? n : Number.NaN;
    },
    Number.NaN,
    budget,
  );
}

function extractStringPoints(block: string | undefined, budget: ChartParseBudget): string[] {
  return extractIndexedPoints(block, (raw) => decodeXmlEntities(raw), "", budget);
}

function extractCategoryLevels(block: string | undefined, budget: ChartParseBudget): string[][] {
  const ref = matchBalancedTags(block ?? "", ["c:multiLvlStrRef"])[0];
  const cache = matchBalancedTags(ref?.body ?? "", ["c:multiLvlStrCache"])[0];
  return matchBalancedTags(cache?.body ?? "", ["c:lvl"])
    .slice(0, 8)
    .map(({ body }) => extractStringPoints(body, budget));
}

function parseSingleSeries(
  serXml: string,
  seriesType: OoxmlChartType,
  budget: ChartParseBudget,
  isSecondary: boolean,
  plotLabels: ChartDataLabels | undefined,
): OoxmlChartSeries {
  const ordering = parseSeriesOrdering(serXml);
  const txBlock = extractFirstTagBody(serXml, "c:tx");
  const name = extractFirstTagBody(txBlock ?? "", "c:v")?.trim() ?? "";
  const catBlock = extractFirstTagBody(serXml, "c:cat");
  const [leaf, ...categoryLevels] = extractCategoryLevels(catBlock, budget);
  const categories = leaf ?? extractStringPoints(catBlock, budget);
  const data = matchBalancedTags(serXml, ["c:errBars", "c:val", "c:yVal", "c:xVal", "c:extLst"]);
  const yBlock =
    data.find(({ tag }) => tag === "c:val")?.body ?? data.find(({ tag }) => tag === "c:yVal")?.body;
  const values = extractNumericPoints(yBlock, budget);
  const xValues = extractNumericPoints(data.find(({ tag }) => tag === "c:xVal")?.body, budget);
  const paint = parseChartSeriesPaint(serXml, seriesType === "line");
  const lineAppearance = seriesType === "line" ? parseChartLineAppearance(serXml) : undefined;
  const pointPaint = parseSeriesPointPaint(serXml, parsePointIndex, seriesType === "bar");
  const dataLabels = mergeChartDataLabels(plotLabels, parseChartDataLabels(serXml));
  const valueFormatCode = extractFormatCode(yBlock);
  const categoryFormatCode = extractFormatCode(catBlock);
  return {
    name: decodeXmlEntities(name),
    ...ordering,
    categories,
    ...(categoryLevels.length ? { categoryLevels } : {}),
    values,
    seriesType,
    ...(isSecondary ? { axis: "secondary" as const } : {}),
    ...(xValues.length > 0 ? { xValues } : {}),
    ...paint,
    ...parseChartSeriesAppearance(serXml, seriesType),
    ...(lineAppearance ? { lineAppearance } : {}),
    ...(seriesType === "bar" ? parseChartNegativeFill(serXml) : {}),
    ...pointPaint,
    ...(dataLabels ? { dataLabels } : {}),
    ...(dataLabels?.defaults.showVal && !dataLabels.defaults.deleted ? { showVal: true } : {}),
    ...(valueFormatCode ? { valueFormatCode } : {}),
    ...(categoryFormatCode ? { categoryFormatCode } : {}),
  };
}

function parseSeriesInBlock(
  blockXml: string,
  seriesType: OoxmlChartType,
  budget: ChartParseBudget,
  isSecondary: boolean,
): OoxmlChartSeries[] {
  const serBlocks = extractAllTagBodies(blockXml, "c:ser");
  if (budget.seriesCount + serBlocks.length > OOXML_CHART_MAX_SERIES) {
    throw new ChartLimitError(
      `Chart series count ${budget.seriesCount + serBlocks.length} exceeds limit (${OOXML_CHART_MAX_SERIES}).`,
    );
  }
  budget.seriesCount += serBlocks.length;
  const plotLabels = parseChartDataLabels(blockXml);
  const gapWidth = parseBarGapWidth(blockXml, seriesType);
  const areaGrouping = seriesType === "area" ? readAreaGrouping(blockXml) : undefined;
  const scatterStyle = seriesType === "scatter" ? parseScatterStyle(blockXml) : undefined;
  const upDownBars = seriesType === "line" ? parseUpDownBars(blockXml) : undefined;
  const connector =
    seriesType === "line" || seriesType === "bar"
      ? parseChartConnector(blockXml, seriesType === "line" ? "c:dropLines" : "c:serLines")
      : undefined;
  const varyColors = seriesType === "bar" && serBlocks.length === 1 && parseVaryColors(blockXml);
  return serBlocks.map((serXml) => ({
    ...parseSingleSeries(serXml, seriesType, budget, isSecondary, plotLabels),
    ...(varyColors ? { varyColors: true as const } : {}),
    ...(connector ? { connector } : {}),
    ...(gapWidth !== undefined ? { gapWidth } : {}),
    ...(areaGrouping ? { areaGrouping } : {}),
    ...(scatterStyle ? { scatterStyle } : {}),
    ...(upDownBars ? { upDownBars } : {}),
  }));
}

function parseBarOverlap(plotXml: string): number | undefined {
  const raw = /<c:overlap\b[^>]*\bval\s*=\s*["']([+-]?\d+)["']/.exec(plotXml)?.[1];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return value >= -100 && value <= 100 ? value : undefined;
}

function readPlotGrouping(xml: string): string | undefined {
  return /<c:grouping\b[^>]*\bval\s*=\s*["']([^"']+)["']/.exec(xml)?.[1];
}

function readAreaGrouping(xml: string): OoxmlChartSeries["areaGrouping"] {
  const grouping = readPlotGrouping(xml);
  return grouping === "stacked" || grouping === "percentStacked" ? grouping : "standard";
}

function readSinglePlotGrouping(plots: ReturnType<typeof matchBalancedTags>): string | undefined {
  const first = plots[0];
  return plots.length === 1 && (first?.tag === "c:lineChart" || first?.tag === "c:areaChart")
    ? readPlotGrouping(first.body)
    : undefined;
}

function parsePlotsInArea(
  plots: ReturnType<typeof matchBalancedTags>,
  secondaryAxIds: Set<string>,
): {
  series: OoxmlChartSeries[];
  barDir?: string;
  grouping?: string;
  hasSecondaryAxis: boolean;
} {
  const budget: ChartParseBudget = { seriesCount: 0, totalPoints: 0 };
  const series: OoxmlChartSeries[] = [];
  const isCombo = plots.length > 1;
  let barDir: string | undefined;
  let grouping = readSinglePlotGrouping(plots);
  let hasSecondaryAxis = false;

  for (const plot of plots) {
    const mapped = mapPlotTagToType(plot.tag);
    if (plot.tag === "c:barChart") {
      barDir = /<c:barDir\b[^>]*\bval\s*=\s*["']([^"']+)["']/.exec(plot.body)?.[1];
      grouping = readPlotGrouping(plot.body);
    }
    const { isSecondary, scatterXId } = plotAxisBinding(
      plot.body,
      mapped.type === "scatter",
      secondaryAxIds,
    );
    const parsed = parseSeriesInBlock(plot.body, mapped.type, budget, isSecondary);
    const overlap = mapped.type === "bar" ? parseBarOverlap(plot.body) : undefined;
    hasSecondaryAxis ||= isSecondary && parsed.length > 0;
    for (const item of parsed) {
      if (!isCombo) delete item.seriesType;
      if (scatterXId) item.scatterXId = scatterXId;
      if (overlap !== undefined) item.barOverlap = overlap;
    }
    series.push(...parsed);
  }
  return { series: sortOrderedSeries(series), barDir, grouping, hasSecondaryAxis };
}

function describeChartPlots(plotArea: string, plots: ReturnType<typeof matchBalancedTags>) {
  const scatterXIds = readScatterXAxisIds(plots);
  if (horizontalComboPlots(plots))
    return {
      first: mapPlotTagToType("c:barChart"),
      secondaryValAxIds: resolveOrthogonalValAxIds(plotArea, plots),
      scatterXIds,
    };
  return {
    first: mapPlotTagToType(
      (plots.find(({ tag }) => tag !== "c:scatterChart") ?? plots[0])?.tag ?? "",
    ),
    secondaryValAxIds: resolveSecondaryValAxIds(plotArea, scatterXIds),
    scatterXIds,
  };
}

/**
 * Parses OOXML chart XML (`xl/charts/*.xml` or `word/charts/*.xml`) preserving per-plot types
 * for combo charts, secondary value axis linkage (#1599), direct chart title only (ignoring
 * axis titles), bar direction/grouping, data limits (#1390), and flagging unsupported chart kinds
 * explicitly instead of drawing them as bars (#1027).
 */
export function parseOoxmlChartXml(xml: string): OoxmlChart {
  const titleSource = readChartTitle(xml);
  const title = titleSource.text;
  const plotArea = extractFirstTagBody(xml, "c:plotArea") ?? xml;
  const { supported: plots, omitted } = selectSupportedChartPlots(
    matchBalancedTags(plotArea, CHART_PLOT_TAGS),
  );
  if (plots.length === 0) {
    return {
      type: "unsupported",
      unsupportedType: "unknown",
      ...(title ? { title } : {}),
      series: [],
    };
  }
  const { first, secondaryValAxIds, scatterXIds } = describeChartPlots(plotArea, plots);
  try {
    const parsed = parsePlotsInArea(plots, secondaryValAxIds);
    const axesMeta = parseChartAxesMeta(plotArea, secondaryValAxIds, scatterXIds);
    const legendMeta = parseLegendMeta(xml);
    const plotLayout = parseManualChartLayout(plotArea);
    const extras = parseChartExtras(xml, plotArea);
    const omittedFeatures = unsupportedChartFeatures(xml, plotArea, plots).filter(
      (feature) =>
        !extras.extras?.handled.includes(feature) &&
        !(
          feature === "up/down bars" &&
          parsed.barDir !== "bar" &&
          hasRenderableUpDownBars(parsed.series)
        ),
    );
    return applyDefaultChartStyle({
      type: first.type,
      ...(omitted.length ? { omittedPlots: omitted } : {}),
      ...(omittedFeatures.length ? { omittedFeatures } : {}),
      ...(first.unsupported ? { unsupportedType: first.unsupported } : {}),
      ...(parsed.barDir ? { barDir: parsed.barDir } : {}),
      ...(parsed.grouping ? { grouping: parsed.grouping } : {}),
      ...(parsed.hasSecondaryAxis ? { hasSecondaryAxis: true } : {}),
      ...legendMeta,
      ...extras,
      ...(plotLayout ? { plotLayout } : {}),
      ...parseChartAppearance(xml, plots[0]),
      ...axesMeta,
      ...resolveChartTitle(titleSource, parsed.series),
      series: parsed.series,
    });
  } catch (err) {
    if (err instanceof ChartLimitError) {
      return {
        type: "unsupported",
        unsupportedType: "limitExceeded",
        ...(title ? { title } : {}),
        series: [],
        warnings: [err.message],
      };
    }
    throw err;
  }
}
