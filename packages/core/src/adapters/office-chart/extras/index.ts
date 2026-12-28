import type { PlotRect } from "../../office-chart-axes.js";
import type { ChartBounds, ChartCartesianPlan } from "../../office-chart-geometry.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import type { OoxmlChart } from "../chart-types.js";
import { parseUnsignedChartVal } from "../series-order.js";
import {
  type ChartDataTable,
  dataTableSpace,
  drawDataTable,
  parseDataTable,
} from "./data-table.js";
import { type ChartErrorBar, drawErrorBars, parseErrorBars } from "./error-bars.js";
import { themedColor } from "./theme-color.js";
import { type ChartTrendline, drawTrendlines, parseTrendlines } from "./trendline.js";
import {
  type ChartUserObject,
  type ChartUserShape,
  drawChartUserShapes,
  isPicture,
  parseChartDrawing,
  parseChartUserShapes,
} from "./user-shapes.js";

/** Accessories drawn over or under a chart's series: trendlines, error bars, a data table, shapes. */
export interface ChartExtras {
  /** The names of `unsupportedChartFeatures` that are drawn, so no notice lists them. */
  handled: string[];
  /** Keyed by the series' `c:idx`. */
  trendlines?: Record<number, ChartTrendline[]>;
  errorBars?: Record<number, ChartErrorBar[]>;
  dataTable?: ChartDataTable;
  userShapes?: ChartUserObject[];
}

/** The `c:ser` blocks of the plot area with the `c:idx` they are known by. */
function seriesBlocks(plotArea: string): Array<{ index: number; body: string }> {
  return matchBalancedTags(plotArea, ["c:ser"]).flatMap(({ body }, position) => {
    const idx = matchBalancedTags(body, ["c:idx", "c:dPt", "c:dLbls"]).find(
      (node) => node.tag === "c:idx",
    );
    return { index: parseUnsignedChartVal(idx?.attrs ?? "") ?? position, body };
  });
}

/** What `parse` finds in each series, keyed by `c:idx`; undefined when no series has any. */
function perSeries<T>(
  plotArea: string,
  tag: string,
  parse: (serXml: string) => T[],
): Record<number, T[]> | undefined {
  if (!plotArea.includes(tag)) return undefined;
  const out: Record<number, T[]> = {};
  for (const { index, body } of seriesBlocks(plotArea)) {
    const found = parse(body);
    if (found.length) out[index] = found;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Spread into the parsed chart. */
export { parseChartUserShapes };

/** The relationship ids of the pictures a chart drawing needs decoded (#3734). */
export function chartDrawingPictures(drawingXml: string): string[] {
  const ids = parseChartDrawing(drawingXml).shapes.flatMap((object) =>
    isPicture(object) ? [object.relId] : [],
  );
  return [...new Set(ids)];
}

export function parseChartExtras(_xml: string, plotArea: string): { extras?: ChartExtras } {
  const trendlines = perSeries(plotArea, "<c:trendline", parseTrendlines);
  // Horizontal bars are drawn on scatter charts only; elsewhere the notice stays for them.
  const scatter = plotArea.includes("<c:scatterChart");
  let flat = false;
  const errorBars = perSeries(plotArea, "<c:errBars", (serXml) =>
    parseErrorBars(serXml).filter((bar) => {
      const drawn = scatter || !bar.horizontal;
      flat ||= !drawn;
      return drawn;
    }),
  );
  const dataTable = parseDataTable(plotArea);
  const handled = [
    ...(trendlines ? ["trendline"] : []),
    ...(errorBars && !flat ? ["error bars"] : []),
    ...(dataTable ? ["data table"] : []),
  ];
  if (!trendlines && !errorBars && !dataTable) return {};
  return {
    extras: {
      handled,
      ...(trendlines ? { trendlines } : {}),
      ...(errorBars ? { errorBars } : {}),
      ...(dataTable ? { dataTable } : {}),
    },
  };
}

const extrasOf = (chart: OoxmlChart) => (chart as { extras?: ChartExtras }).extras;

/** Height the accessories need below the plot. */
export function chartExtrasSpace(chart: OoxmlChart, bounds: ChartBounds): number {
  return extrasOf(chart)?.dataTable ? dataTableSpace(chart, bounds) : 0;
}

/** Called once after the series, for every chart type; `plan` is absent for pie charts. */
export function drawChartExtras(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plan: ChartCartesianPlan | undefined,
  plot: PlotRect,
  bounds: ChartBounds,
  bitmapByPath?: ReadonlyMap<string, CanvasImageSource | null>,
): void {
  const extras = extrasOf(bitmapByPath ? withChartPictures(chart, bitmapByPath) : chart);
  if (!extras) return;
  // Shapes lie on the chart itself, so they are drawn for pie charts too, over everything else.
  if (plan) drawPlotExtras(ctx, chart, extras, plan, plot, bounds);
  if (extras.userShapes) drawChartUserShapes(ctx, extras.userShapes, bounds);
}

function drawPlotExtras(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  extras: ChartExtras,
  plan: ChartCartesianPlan,
  plot: PlotRect,
  bounds: ChartBounds,
): void {
  if (extras.dataTable) drawDataTable(ctx, chart, extras.dataTable, plot, bounds);
  if (extras.errorBars) drawErrorBars(ctx, chart, plan, plot, extras.errorBars);
  if (extras.trendlines) drawTrendlines(ctx, chart, plan, plot, extras.trendlines);
}

/**
 * Adds the shapes of the chart's `chartDrawing` part (the one `c:userShapes` points to) to a
 * parsed chart, and drops "user shapes" from the features it reports as missing (#3393).
 */
export function attachChartUserShapes(
  chart: OoxmlChart,
  drawingXml: string,
  pictures?: ReadonlyMap<string, CanvasImageSource | string>,
): OoxmlChart {
  const drawing = parseChartDrawing(drawingXml);
  let incomplete = drawing.incomplete;
  const userShapes = drawing.shapes.flatMap((object): ChartUserObject[] => {
    if (!isPicture(object)) return [object];
    const source = pictures?.get(object.relId);
    incomplete ||= !source;
    if (!source) return [];
    return [
      typeof source === "string" ? { ...object, path: source } : { ...object, image: source },
    ];
  });
  if (!userShapes.length) return chart;
  const extras = extrasOf(chart);
  // The notice stays while a picture or an unplaceable group member is left out.
  const done = incomplete ? [] : ["user shapes"];
  const omittedFeatures = chart.omittedFeatures?.filter((name) => !done.includes(name));
  const next = {
    ...chart,
    extras: { ...extras, handled: [...(extras?.handled ?? []), ...done], userShapes },
  };
  if (omittedFeatures?.length) next.omittedFeatures = omittedFeatures;
  else delete next.omittedFeatures;
  return next;
}

function themedTable(table: ChartDataTable, theme: ReadonlyMap<string, string>): ChartDataTable {
  const text = themedColor(table.text, theme);
  return text ? { ...table, text } : table;
}

function themedShape(shape: ChartUserShape, theme: ReadonlyMap<string, string>): ChartUserShape {
  const fill = themedColor(shape.fill, theme);
  const line = themedColor(shape.line, theme);
  return {
    ...shape,
    ...(fill ? { fill } : {}),
    ...(line ? { line } : {}),
    lines: shape.lines.map((text) => ({
      ...text,
      color: themedColor(text.color, theme) ?? text.color,
    })),
  };
}

/**
 * Resolves the theme colors of trendlines and user shapes in the owning slide or workbook,
 * without changing the shared chart (#3731, #3735).
 */
export function resolveChartExtrasTheme(
  chart: OoxmlChart,
  theme: ReadonlyMap<string, string>,
): OoxmlChart {
  const extras = extrasOf(chart);
  if (!extras?.trendlines && !extras?.userShapes && !extras?.dataTable?.text) return chart;
  const trendlines = Object.fromEntries(
    Object.entries(extras.trendlines ?? {}).map(([index, trends]) => [
      index,
      trends.map((trend) => {
        const stroke = themedColor(trend.stroke, theme);
        return stroke ? { ...trend, stroke } : trend;
      }),
    ]),
  );
  const userShapes = extras.userShapes?.map((shape) =>
    isPicture(shape) ? shape : themedShape(shape, theme),
  );
  const next: ChartExtras = {
    ...extras,
    ...(extras.trendlines ? { trendlines } : {}),
    ...(userShapes ? { userShapes } : {}),
    ...(extras.dataTable ? { dataTable: themedTable(extras.dataTable, theme) } : {}),
  };
  return { ...chart, ...{ extras: next } };
}

const picturesOf = (chart: OoxmlChart) => (extrasOf(chart)?.userShapes ?? []).filter(isPicture);

/** The archive paths of the pictures still to be decoded, for the host's media loading. */
export function chartPicturePaths(chart: OoxmlChart): string[] {
  return picturesOf(chart).flatMap((picture) => (picture.path ? [picture.path] : []));
}

/**
 * The chart with its decoded pictures, ready to draw; the shared chart is not changed. Call it
 * before the chart is rendered, so that the notice names a picture that failed to decode.
 */
export function withChartPictures(
  chart: OoxmlChart,
  bitmaps: ReadonlyMap<string, CanvasImageSource | null>,
): OoxmlChart {
  const extras = extrasOf(chart);
  if (!extras?.userShapes || !chartPicturePaths(chart).length) return chart;
  let missing = false;
  const userShapes = extras.userShapes.map((object) => {
    if (!isPicture(object) || !object.path) return object;
    const image = bitmaps.get(object.path);
    missing ||= !image;
    return image ? { ...object, image } : object;
  });
  const next = { ...chart, ...{ extras: { ...extras, userShapes } } };
  // A picture that could not be decoded is reported like one that was never there.
  if (missing && !chart.omittedFeatures?.includes("user shapes"))
    next.omittedFeatures = [...(chart.omittedFeatures ?? []), "user shapes"];
  return next;
}
