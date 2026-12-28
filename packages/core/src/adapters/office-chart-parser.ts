import { decodeXmlEntities } from "../xml-entities.js";
import { parseSeriesOrdering, sortOrderedSeries } from "./office-chart/series-order.js";
import { parseChartSeriesPaint } from "./office-chart/theme-fill.js";
import {
  extractFormatCode,
  parseChartAxesMeta,
  parseDate1904Flag,
  parseLegendMeta,
  parseSeriesPointColors,
  parseShowValFlag,
} from "./office-chart-meta.js";
import { extractAllTagBodies, matchBalancedTags } from "./office-xml-balance.js";

export const OOXML_CHART_MAX_SERIES = 64;
export const OOXML_CHART_MAX_POINTS = 10_000;
export const OOXML_CHART_MAX_POINT_INDEX = 10_000;
export const OOXML_CHART_MAX_TOTAL_POINTS = 50_000;

export type OoxmlChartType = "bar" | "line" | "pie" | "unsupported";

export interface OoxmlChartAxis {
  /** Explicit axis minimum bound (`c:scaling > c:min`). */
  min?: number;
  /** Explicit axis maximum bound (`c:scaling > c:max`). */
  max?: number;
  /** Axis title (`c:title`). */
  title?: string;
  /** OOXML axis number/date format code (`c:numFmt formatCode="..."`). */
  numFmt?: string;
  /** Suppresses axis tick labels without deleting the axis line. */
  tickLblPos?: "none";
  /** Axis scaling direction (`c:scaling > c:orientation`). */
  orientation?: "minMax" | "maxMin";
  /** Where the perpendicular scale intersects this axis. */
  crosses?: "autoZero" | "min" | "max";
  crossesAt?: number;
  crossBetween?: "between" | "midCat";
  logBase?: number;
  majorUnit?: number;
  majorGridlines?: true;
  displayUnit?: number;
  deleted?: true;
  tickLblSkip?: number;
  tickLabelRotation?: number;
}

export interface OoxmlChartSeries {
  name: string;
  order?: number;
  index?: number;
  categories: string[];
  values: number[];
  /** Per-series plot type for combo charts (`c:barChart` + `c:lineChart`) (#1027). */
  seriesType?: OoxmlChartType;
  /** Clustered bar plot overlap percentage (`c:overlap`, −100 to 100). */
  barOverlap?: number;
  /** Value axis binding (`"primary"` or `"secondary"`) for combo charts (#1599). */
  axis?: "primary" | "secondary";
  /** X values for scatter charts when present. */
  xValues?: number[];
  /** Explicit series fill/line color (`c:ser > c:spPr`) (#1601). */
  color?: string;
  schemeColor?: string;
  noFill?: true;
  /** Explicit per-point fill colors (`c:ser > c:dPt`) keyed by point index (#1600). */
  pointColors?: Record<number, string>;
  /** Whether data value labels (`c:dLbls > c:showVal`) are enabled (#1600, #1601). */
  showVal?: boolean;
  /** Number format code for values (`c:val` cache/literal `c:formatCode`) (#1601). */
  valueFormatCode?: string;
  /** Number/date format code for categories (`c:cat` cache/literal `c:formatCode`) (#1601). */
  categoryFormatCode?: string;
}

export interface OoxmlChart {
  type: OoxmlChartType;
  title?: string;
  /** Horizontal/vertical bar direction (`bar` or `col`) and grouping (`clustered`, `stacked`, etc.). */
  barDir?: string;
  grouping?: string;
  /** Direct plot type name when `type === "unsupported"` (e.g. `doughnutChart`, `areaChart`, `scatterChart`, `limitExceeded`). */
  unsupportedType?: string;
  /** True when at least one series is bound to a secondary value axis (#1599). */
  hasSecondaryAxis?: boolean;
  /** False when `<c:chart>` omits `<c:legend>` or sets `<c:delete val="1"/>` (#1602). */
  showLegend?: boolean;
  /** Legend position code (`b`, `t`, `l`, `r`, `tr`) when present. */
  legendPos?: string;
  deletedLegendEntries?: number[];
  /** True when workbook/chart uses the 1904 Excel date epoch (`c:date1904`). */
  date1904?: boolean;
  /** Parsed category/date axis metadata (#1601). */
  catAxis?: OoxmlChartAxis;
  /** Parsed primary value axis metadata (#1601). */
  valAxis?: OoxmlChartAxis;
  /** Parsed secondary value axis metadata (#1601). */
  secondaryValAxis?: OoxmlChartAxis;
  /** Non-fatal warnings emitted while parsing this chart (e.g. data limit exceeded, #1390). */
  warnings?: string[];
  series: OoxmlChartSeries[];
}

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
  if (tag === "c:pieChart") return { type: "pie" };
  return { type: "unsupported", unsupported: tag.slice(2) };
}

function extractDirectChartTitle(xml: string): string {
  const chartNode = matchBalancedTags(xml, ["c:chart"])[0];
  const scope = chartNode ? chartNode.body : xml;
  const direct = matchBalancedTags(scope, ["c:title", "c:plotArea"]).find(
    (n) => n.tag === "c:title",
  );
  return direct ? extractAllTagBodies(direct.body, "a:t").join("").trim() : "";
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

function extractAxIds(block: string): string[] {
  const ids: string[] = [];
  for (const m of block.matchAll(/<c:axId\b[^>]*\bval\s*=\s*["']([^"']+)["']/g)) {
    if (m[1]) ids.push(m[1]);
  }
  return ids;
}

function resolveSecondaryValAxIds(plotArea: string): Set<string> {
  const valAxes = matchBalancedTags(plotArea, ["c:valAx"]);
  const secondary = new Set<string>();
  if (valAxes.length < 2) return secondary;
  const parsed = valAxes
    .map((ax) => ({
      id: extractAxIds(ax.body)[0],
      pos: /<c:axPos\b[^>]*\bval\s*=\s*["']([^"']+)["']/.exec(ax.body)?.[1]?.toLowerCase(),
    }))
    .filter((ax): ax is { id: string; pos: string | undefined } => Boolean(ax.id));
  if (parsed.length < 2) return secondary;
  const primary = parsed.find((ax) => ax.pos === "l" || ax.pos === "b") ?? parsed[0];
  for (const ax of parsed) {
    if (ax.id !== primary?.id) secondary.add(ax.id);
  }
  return secondary;
}

function parseSingleSeries(
  serXml: string,
  seriesType: OoxmlChartType,
  budget: ChartParseBudget,
  isSecondary: boolean,
  plotShowVal: boolean | undefined,
): OoxmlChartSeries {
  const ordering = parseSeriesOrdering(serXml);
  const txBlock = extractFirstTagBody(serXml, "c:tx");
  const name = extractFirstTagBody(txBlock ?? "", "c:v")?.trim() ?? "";
  const catBlock = extractFirstTagBody(serXml, "c:cat");
  const categories = extractStringPoints(catBlock, budget);
  const yBlock = extractFirstTagBody(serXml, "c:val") ?? extractFirstTagBody(serXml, "c:yVal");
  const values = extractNumericPoints(yBlock, budget);
  const xValues = extractNumericPoints(extractFirstTagBody(serXml, "c:xVal"), budget);
  const paint = parseChartSeriesPaint(serXml, seriesType === "line");
  const pointColors = parseSeriesPointColors(serXml, parsePointIndex);
  const showVal = parseShowValFlag(serXml, false) ?? plotShowVal;
  const valueFormatCode = extractFormatCode(yBlock);
  const categoryFormatCode = extractFormatCode(catBlock);
  return {
    name: decodeXmlEntities(name),
    ...ordering,
    categories,
    values,
    seriesType,
    ...(isSecondary ? { axis: "secondary" as const } : {}),
    ...(xValues.length > 0 ? { xValues } : {}),
    ...paint,
    ...(pointColors ? { pointColors } : {}),
    ...(showVal === true ? { showVal: true } : {}),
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
  const plotShowVal = parseShowValFlag(blockXml, true);
  return serBlocks.map((serXml) =>
    parseSingleSeries(serXml, seriesType, budget, isSecondary, plotShowVal),
  );
}

function parseBarOverlap(plotXml: string): number | undefined {
  const raw = /<c:overlap\b[^>]*\bval\s*=\s*["']([+-]?\d+)["']/.exec(plotXml)?.[1];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return value >= -100 && value <= 100 ? value : undefined;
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
  let grouping: string | undefined;
  let hasSecondaryAxis = false;

  for (const plot of plots) {
    const mapped = mapPlotTagToType(plot.tag);
    if (plot.tag === "c:barChart") {
      barDir = /<c:barDir\b[^>]*\bval="([^"]+)"/.exec(plot.body)?.[1];
      grouping = /<c:grouping\b[^>]*\bval="([^"]+)"/.exec(plot.body)?.[1];
    }
    const isSecondary =
      secondaryAxIds.size > 0 && extractAxIds(plot.body).some((id) => secondaryAxIds.has(id));
    const parsed = parseSeriesInBlock(plot.body, mapped.type, budget, isSecondary);
    const overlap = mapped.type === "bar" ? parseBarOverlap(plot.body) : undefined;
    if (isSecondary && parsed.length > 0) hasSecondaryAxis = true;
    for (const item of parsed) {
      if (!isCombo) delete item.seriesType;
      if (overlap !== undefined) item.barOverlap = overlap;
    }
    series.push(...parsed);
  }
  return { series: sortOrderedSeries(series), barDir, grouping, hasSecondaryAxis };
}

/**
 * Parses OOXML chart XML (`xl/charts/*.xml` or `word/charts/*.xml`) preserving per-plot types
 * for combo charts, secondary value axis linkage (#1599), direct chart title only (ignoring
 * axis titles), bar direction/grouping, data limits (#1390), and flagging unsupported chart kinds
 * explicitly instead of drawing them as bars (#1027).
 */
export function parseOoxmlChartXml(xml: string): OoxmlChart {
  const titleText = extractDirectChartTitle(xml);
  const title = titleText ? decodeXmlEntities(titleText) : undefined;
  const plotArea = extractFirstTagBody(xml, "c:plotArea") ?? xml;
  const plots = matchBalancedTags(plotArea, CHART_PLOT_TAGS);
  if (plots.length === 0) {
    return {
      type: "unsupported",
      unsupportedType: "unknown",
      ...(title ? { title } : {}),
      series: [],
    };
  }
  const first = mapPlotTagToType(plots[0]?.tag ?? "");
  try {
    const secondaryValAxIds = resolveSecondaryValAxIds(plotArea);
    const parsed = parsePlotsInArea(plots, secondaryValAxIds);
    const axesMeta = parseChartAxesMeta(plotArea, secondaryValAxIds);
    const legendMeta = parseLegendMeta(xml);
    const date1904 = parseDate1904Flag(xml);
    return {
      type: first.type,
      ...(first.unsupported ? { unsupportedType: first.unsupported } : {}),
      ...(parsed.barDir ? { barDir: parsed.barDir } : {}),
      ...(parsed.grouping ? { grouping: parsed.grouping } : {}),
      ...(parsed.hasSecondaryAxis ? { hasSecondaryAxis: true } : {}),
      ...legendMeta,
      ...(date1904 ? { date1904: true } : {}),
      ...axesMeta,
      ...(title ? { title } : {}),
      series: parsed.series,
    };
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
