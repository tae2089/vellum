import { decodeXmlEntities } from "../xml-entities.js";
import {
  type ChartOutline,
  readChartFrame,
  readChartOutline,
  readChartPlotFrame,
} from "./office-chart/chart-frame.js";
import { parseChartTextAppearance } from "./office-chart/chart-text-appearance.js";
import {
  type ChartAxisMarkup,
  type ChartXmlChild,
  chartChildValue,
  readChartChildren,
} from "./office-chart/chart-xml-children.js";
import { parseMajorTickMark } from "./office-chart/major-tick-marks.js";
import { parseManualChartLayout } from "./office-chart/manual-layout.js";
import { parseUnsignedChartVal } from "./office-chart/series-order.js";
import { readChart3DSurface } from "./office-chart/style-effects.js";
import { extractSolidFillHex } from "./office-chart-format.js";
import type { OoxmlChart, OoxmlChartAxis, OoxmlChartSeries } from "./office-chart-parser.js";
import {
  type BalancedTagMatch,
  extractAllTagBodies,
  matchBalancedTags,
} from "./office-xml-balance.js";

function parseBoolTagVal(body: string, tag: string): boolean | undefined {
  const re = new RegExp(`<${tag}\\b([^>]*)\\/?>`);
  const match = re.exec(body);
  if (!match) return undefined;
  const val = /\bval\s*=\s*["']([^"']+)["']/i.exec(match[1] ?? "")?.[1]?.toLowerCase();
  if (val === undefined) return true;
  if (val === "1" || val === "true") return true;
  if (val === "0" || val === "false") return false;
  return undefined;
}

type PointPaint = Pick<OoxmlChartSeries, "pointColors" | "pointOutlines">;

function readPointFill(shape: string, bar: boolean): string | undefined {
  const fill = matchBalancedTags(shape, ["a:solidFill", "a:ln"]).find(
    ({ tag }) => tag === "a:solidFill",
  );
  return (
    extractSolidFillHex(fill?.body) ??
    (bar ? undefined : extractSolidFillHex(matchBalancedTags(shape, ["a:ln"])[0]?.body))
  );
}

/** A bar point outline is not a fill override; the two are independent. */
export function parseSeriesPointPaint(
  serXml: string,
  validateIndex: (attrs: string, fallbackIdx: number) => number,
  bar: boolean,
): PointPaint {
  const pointColors: Record<number, string> = {};
  const pointOutlines: Record<number, ChartOutline> = {};
  for (const [i, { body }] of matchBalancedTags(serXml, ["c:dPt"]).entries()) {
    const idxNode = matchBalancedTags(body, ["c:idx", "c:spPr"]).find(({ tag }) => tag === "c:idx");
    const idxVal = /\bval\s*=\s*["']([^"']+)["']/.exec(idxNode?.attrs ?? "")?.[1];
    const idx = validateIndex(idxVal !== undefined ? `idx="${idxVal}"` : "", i);
    const shape =
      matchBalancedTags(body, ["c:spPr", "c:marker", "c:dLbls"]).find(({ tag }) => tag === "c:spPr")
        ?.body ?? "";
    const color = readPointFill(shape, bar);
    const outline = bar ? readChartOutline(shape, true) : undefined;
    if (color) pointColors[idx] = color;
    if (outline) pointOutlines[idx] = outline;
  }
  return {
    ...(Object.keys(pointColors).length ? { pointColors } : {}),
    ...(Object.keys(pointOutlines).length ? { pointOutlines } : {}),
  };
}

/** Extracts `<c:formatCode>` from a series `c:val` or `c:cat` block. */
export function extractFormatCode(block: string | undefined): string | undefined {
  if (!block) return undefined;
  const raw = extractAllTagBodies(block, "c:formatCode")[0]?.trim();
  if (!raw || raw.toLowerCase() === "general") return undefined;
  return decodeXmlEntities(raw);
}

function parseAxisCrossing(
  children: readonly ChartXmlChild[],
): Pick<OoxmlChartAxis, "crosses" | "crossesAt"> {
  const raw = chartChildValue(children, "crossesAt")?.trim();
  const crossesAt = raw ? Number(raw) : NaN;
  if (Number.isFinite(crossesAt)) return { crossesAt };
  const crosses = chartChildValue(children, "crosses");
  if (crosses === "autoZero" || crosses === "min" || crosses === "max") return { crosses };
  return {};
}

function parseCrossBetween(body: string): Pick<OoxmlChartAxis, "crossBetween"> {
  const crossBetween = /<c:crossBetween\b[^>]*\bval\s*=\s*["'](between|midCat)["']/.exec(body)?.[1];
  return crossBetween === "midCat" || crossBetween === "between" ? { crossBetween } : {};
}

function parseTickLabelSkip(body: string): Pick<OoxmlChartAxis, "tickLblSkip"> {
  const value = Number(/<c:tickLblSkip\b[^>]*\bval\s*=\s*["']([0-9]+)["']/.exec(body)?.[1]);
  return value >= 1 && value <= 0xffffffff ? { tickLblSkip: value } : {};
}

const DISPLAY_UNITS = new Map([
  ["hundreds", 1e2],
  ["thousands", 1e3],
  ["tenThousands", 1e4],
  ["hundredThousands", 1e5],
  ["millions", 1e6],
  ["tenMillions", 1e7],
  ["hundredMillions", 1e8],
  ["billions", 1e9],
  ["trillions", 1e12],
]);

function parseValueAxisTicks(body: string): Pick<OoxmlChartAxis, "majorGridlines" | "displayUnit"> {
  const grid = /<c:majorGridlines\b/.test(body);
  const units = matchBalancedTags(body, ["c:dispUnits"])[0]?.body ?? "";
  const builtIn = /<c:builtInUnit\b[^>]*\bval\s*=\s*["']([^"']+)["']/.exec(units)?.[1] ?? "";
  const custom = Number(/<c:custUnit\b[^>]*\bval\s*=\s*["']([^"']+)["']/.exec(units)?.[1]);
  const divisor = DISPLAY_UNITS.get(builtIn) ?? custom;
  return {
    ...(grid ? { majorGridlines: true } : {}),
    ...(Number.isFinite(divisor) && divisor > 0 ? { displayUnit: divisor } : {}),
  };
}

function parseTickLabelRotation(body: string): Pick<OoxmlChartAxis, "tickLabelRotation"> {
  const textProps = matchBalancedTags(body, ["c:txPr"])[0]?.body ?? "";
  const raw = /<a:bodyPr\b[^>]*\brot\s*=\s*["']([+-]?\d+)["']/.exec(textProps)?.[1];
  const rotation = Number(raw);
  return Math.abs(rotation) <= 5400000
    ? { tickLabelRotation: (rotation * Math.PI) / 10800000 }
    : {};
}

/** Reads a chart number format attribute without interpreting quoted mask characters. */
export function parseChartNumFmt(body: string, keepGeneral = false): string | undefined {
  const numFmtAttr = /<c:numFmt\b[^>]*\bformatCode\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(body);
  const numFmtRaw = numFmtAttr?.[1] ?? numFmtAttr?.[2];
  return numFmtRaw && (keepGeneral || numFmtRaw.trim().toLowerCase() !== "general")
    ? decodeXmlEntities(numFmtRaw.trim())
    : undefined;
}

function parseAxisScaling(
  axis: ChartAxisMarkup,
): Pick<OoxmlChartAxis, "min" | "max" | "logBase" | "orientation"> {
  const node = axis.children.find(({ localName }) => localName === "scaling");
  if (!node) return {};
  const scaling = readChartChildren(node.body, [node.attrs, ...axis.scopes]);
  const min = Number.parseFloat(chartChildValue(scaling, "min") ?? "");
  const max = Number.parseFloat(chartChildValue(scaling, "max") ?? "");
  const logBase = Number(chartChildValue(scaling, "logBase"));
  const orientation = chartChildValue(scaling, "orientation");
  return {
    ...(Number.isFinite(min) ? { min } : {}),
    ...(Number.isFinite(max) ? { max } : {}),
    ...(logBase >= 2 && logBase <= 1000 ? { logBase } : {}),
    ...(orientation === "minMax" || orientation === "maxMin" ? { orientation } : {}),
  };
}

function parseSingleAxis(axis: ChartAxisMarkup): OoxmlChartAxis {
  const {
    children,
    element: { body },
  } = axis;
  const majorUnit = Number(chartChildValue(children, "majorUnit"));
  const titleNode = matchBalancedTags(body, ["c:title"])[0];
  const titleText = titleNode
    ? extractAllTagBodies(titleNode.body, "a:t").join("").trim() ||
      extractAllTagBodies(titleNode.body, "c:v").join("").trim()
    : "";
  const numFmt = parseChartNumFmt(body);
  const tickLblPos = /<c:tickLblPos\b[^>]*\bval\s*=\s*["']none["']/.test(body) ? "none" : undefined;
  return {
    ...parseAxisCrossing(children),
    ...parseCrossBetween(body),
    ...parseTickLabelSkip(body),
    ...parseTickLabelRotation(body),
    ...parseAxisScaling(axis),
    ...parseValueAxisTicks(body),
    ...parseMajorTickMark(children),
    ...(Number.isFinite(majorUnit) && majorUnit > 0 ? { majorUnit } : {}),
    ...(parseBoolTagVal(body, "c:delete") === true ? { deleted: true } : {}),
    ...(tickLblPos ? { tickLblPos } : {}),
    ...(titleText ? { title: decodeXmlEntities(titleText) } : {}),
    ...(numFmt ? { numFmt } : {}),
  };
}

function hasAxisMeta(ax: OoxmlChartAxis | undefined): ax is OoxmlChartAxis {
  return Boolean(ax && Object.keys(ax).length);
}

function readCategoryAxis(axes: readonly ChartAxisMarkup[]): OoxmlChartAxis | undefined {
  const node = axes.find(
    ({ element }) => element.localName === "catAx" || element.localName === "dateAx",
  );
  if (!node) return undefined;
  const axis = parseSingleAxis(node);
  return node.element.localName === "dateAx" ? { ...axis, dateAxis: true } : axis;
}

/** Parses category/date axis and primary/secondary value axis metadata from `c:plotArea`. */
export function parseChartAxesMeta(
  axes: readonly ChartAxisMarkup[],
  secondaryValAxIds: ReadonlySet<string>,
  scatterXIds: ReadonlySet<string>,
  primaryValAxIds?: ReadonlySet<string>,
): Pick<OoxmlChart, "catAxis" | "valAxis" | "secondaryValAxis" | "scatterXAxis" | "scatterXAxes"> {
  const catAxis = readCategoryAxis(axes);
  const valueAxes = axes
    .filter(({ element }) => element.localName === "valAx")
    .map((axis) => ({
      id: axis.id ?? "",
      axis: parseSingleAxis(axis),
    }));
  const scatterXAxes = new Map(
    valueAxes.filter(({ id }) => scatterXIds.has(id)).map(({ id, axis }) => [id, axis]),
  );
  const yAxes = valueAxes.filter(({ id }) => !scatterXIds.has(id));
  const secondaryValAxis = yAxes.find(({ id }) => secondaryValAxIds.has(id))?.axis;
  const valAxis =
    valueAxes.find(({ id }) => primaryValAxIds?.has(id))?.axis ??
    yAxes.find(({ id }) => !secondaryValAxIds.has(id))?.axis;
  const scatterXAxis = scatterXAxes.get(scatterXIds.values().next().value ?? "");
  return {
    ...(hasAxisMeta(catAxis) ? { catAxis } : {}),
    ...(valAxis ? { valAxis } : {}),
    ...(secondaryValAxis ? { secondaryValAxis } : {}),
    ...(scatterXAxis ? { scatterXAxis } : {}),
    ...(scatterXIds.size > 1 ? { scatterXAxes } : {}),
  };
}

/**
 * Parses legend visibility and position from `<c:chart>`.
 * Bare plot snippets without `<c:chart>` return `{}` (backward-compatible default: shown).
 * Charts WITH `<c:chart>` and no `<c:legend>` (or `<c:delete val="1"/>`) return `showLegend: false`.
 */
export function parseLegendMeta(
  xml: string,
): Pick<OoxmlChart, "showLegend" | "legendPos" | "deletedLegendEntries" | "legendLayout"> {
  const chartNode = matchBalancedTags(xml, ["c:chart"])[0];
  if (!chartNode) return {};
  const legendNode = matchBalancedTags(chartNode.body, ["c:legend", "c:plotArea", "c:title"]).find(
    (n) => n.tag === "c:legend",
  );
  if (!legendNode) return { showLegend: false };
  const nodes = matchBalancedTags(legendNode.body, ["c:legendEntry", "c:delete", "c:extLst"]);
  const deleted = nodes.find((n) => n.tag === "c:delete");
  if (deleted && parseBoolTagVal(deleted.full, "c:delete") === true) return { showLegend: false };
  const deletedLegendEntries: number[] = [];
  for (const entry of nodes) {
    if (entry.tag !== "c:legendEntry" || parseBoolTagVal(entry.body, "c:delete") !== true) continue;
    const index = parseUnsignedChartVal(matchBalancedTags(entry.body, ["c:idx"])[0]?.attrs ?? "");
    if (index !== undefined) deletedLegendEntries.push(index);
  }
  const pos = /<c:legendPos\b[^>]*\bval\s*=\s*["']([^"']+)["']/i.exec(legendNode.body)?.[1];
  const legendLayout = parseManualChartLayout(legendNode.body);
  return {
    ...(pos ? { legendPos: pos } : {}),
    ...(legendLayout ? { legendLayout } : {}),
    ...(deletedLegendEntries.length > 0 ? { deletedLegendEntries } : {}),
  };
}

export function parseChartAppearance(
  xml: string,
  plot?: BalancedTagMatch,
  plotArea?: string,
): Pick<
  OoxmlChart,
  | "date1904"
  | "firstSliceAngle"
  | "styleId"
  | "displayBlanksAs"
  | "frame"
  | "plotFrame"
  | "surface3D"
  | "textAppearance"
> {
  const date1904 = parseDate1904Flag(xml);
  const styleNode = matchBalancedTags(xml, ["c:style", "c:chart", "c:plotArea"])[0];
  const styleId = styleNode?.tag === "c:style" ? parseUnsignedChartVal(styleNode.attrs) : undefined;
  const firstSliceAngle = plot?.tag === "c:pieChart" ? parseFirstSliceAngle(plot.body) : undefined;
  const displayBlanksAs = parseChartDisplayBlanks(xml);
  const frame = readChartFrame(xml);
  const plotFrame = plotArea ? readChartPlotFrame(plotArea) : undefined;
  const is3DPlot = Boolean(
    plot?.tag === "c:bar3DChart" || plot?.tag === "c:line3DChart" || plot?.tag === "c:area3DChart",
  );
  const surface3D = readChart3DSurface(xml, is3DPlot);
  const textAppearance = parseChartTextAppearance(xml);
  return {
    ...(date1904 ? { date1904: true } : {}),
    ...(firstSliceAngle !== undefined ? { firstSliceAngle } : {}),
    ...(styleId !== undefined && styleId >= 1 && styleId <= 48 ? { styleId } : {}),
    ...(displayBlanksAs ? { displayBlanksAs } : {}),
    ...(frame ? { frame } : {}),
    ...(plotFrame ? { plotFrame } : {}),
    ...(surface3D ? { surface3D } : {}),
    ...(textAppearance ? { textAppearance } : {}),
  };
}

function parseChartDisplayBlanks(xml: string): OoxmlChart["displayBlanksAs"] {
  const scope = matchBalancedTags(xml, ["c:chart"])[0]?.body ?? xml;
  const tag = matchBalancedTags(scope, ["c:dispBlanksAs", "c:plotArea"]).find(
    (n) => n.tag === "c:dispBlanksAs",
  );
  const value = /\bval\s*=\s*["'](gap|span|zero)["']/.exec(tag?.attrs ?? "")?.[1];
  return value === "gap" || value === "span" || value === "zero" ? value : undefined;
}

/** Parses the per-point color flag on a bar plot. */
export function parseVaryColors(plot: string): boolean {
  const node = matchBalancedTags(plot, ["c:varyColors", "c:ser"]).find(
    (n) => n.tag === "c:varyColors",
  );
  return node !== undefined && parseBoolTagVal(node.full, "c:varyColors") === true;
}

/** Parses the clockwise first slice angle in degrees. */
function parseFirstSliceAngle(pie: string): number | undefined {
  const raw = /<c:firstSliceAng\b[^>]*\bval\s*=\s*["'](\d+)["']/.exec(pie)?.[1];
  const value = Number(raw);
  return value <= 360 ? value % 360 : undefined;
}

/** Parses optional `<c:date1904>` epoch flag from `<c:chartSpace>`. */
export function parseDate1904Flag(xml: string): boolean {
  return parseBoolTagVal(xml, "c:date1904") === true;
}
