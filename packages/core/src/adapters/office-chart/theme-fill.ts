import { extractSolidFillHex } from "../office-chart-format.js";
import type { OoxmlChart, OoxmlChartSeries } from "../office-chart-parser.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { resolveDrawingColor } from "../pptx/pptx-theme.js";
import { resolveChartFrameTheme, resolveChartPointOutlineTheme } from "./chart-frame.js";
import { resolveChartTextTheme } from "./chart-text-appearance.js";
import { resolveChartExtrasTheme } from "./extras/index.js";
import { resolveChartUpDownTheme } from "./plots/up-down-bars.js";
import {
  builtInChartPalette,
  builtInChartSurface,
  builtInPlotBackground,
} from "./series-styles.js";
import {
  builtIn3DWalls,
  builtInChartEffects,
  resolveChart3DSurfaceTheme,
} from "./style-effects.js";

type SeriesPaint = Pick<
  OoxmlChartSeries,
  "color" | "schemeColor" | "schemeColorXml" | "noFill" | "noStyleEffects"
>;

function readColor(xml: string): SeriesPaint | undefined {
  const color = extractSolidFillHex(xml);
  if (color) return { color };
  const scheme = matchBalancedTags(xml, ["a:schemeClr"])[0];
  const schemeColor = /\bval\s*=\s*["']([a-z][a-z0-9]*)["']/i.exec(scheme?.attrs ?? "")?.[1];
  if (!schemeColor) return undefined;
  return { schemeColor, ...(scheme?.body ? { schemeColorXml: scheme.full } : {}) };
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
  const direct = matchBalancedTags(xml, [
    "c:spPr",
    "c:dPt",
    "c:marker",
    "c:dLbls",
    "c:trendline",
    "c:errBars",
    "c:extLst",
  ]).find((n) => n.tag === "c:spPr");
  if (!direct) return {};
  const line = matchBalancedTags(direct.body, ["a:ln"])[0]?.body ?? "";
  const fill = readFill(direct.body);
  const stroke = readFill(line);
  const noStyleEffects = /<a:effectLst\s*\/>/.test(direct.body);
  return {
    ...((preferLine ? (stroke ?? fill) : (fill ?? stroke)) ?? {}),
    ...(noStyleEffects ? { noStyleEffects: true } : {}),
  };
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

function chartPointPalette(
  chart: OoxmlChart,
  series: OoxmlChartSeries,
  theme: ReadonlyMap<string, string>,
  accents: readonly (string | undefined)[],
): readonly (string | undefined)[] | undefined {
  if (chart.styleId && (chart.type === "pie" || series.varyColors)) {
    return builtInChartPalette(
      chart.styleId,
      Math.max(series.values.length, series.categories.length),
      theme,
    );
  }
  return series.varyColors ? accents : undefined;
}

const EMPTY_CHART_THEME = new Map<string, string>();

export function applyDefaultChartStyle(chart: OoxmlChart): OoxmlChart {
  return chart.styleId ? resolveChartTheme(chart, EMPTY_CHART_THEME) : chart;
}

function resolveSeriesSchemeColor(
  series: OoxmlChartSeries,
  theme: ReadonlyMap<string, string>,
): string | undefined {
  const slot = series.schemeColor;
  if (!slot) return undefined;
  const base = theme.get(slot);
  if (!base || !series.schemeColorXml) return base;
  return resolveDrawingColor(series.schemeColorXml, new Map([[slot, base]])) ?? base;
}

/** Resolves scheme colors in the owning document without mutating shared chart parts. */
export function resolveChartTheme(
  input: OoxmlChart,
  theme: ReadonlyMap<string, string>,
): OoxmlChart {
  const extras = resolveChartExtrasTheme(input, theme);
  const chart = resolveChartUpDownTheme(resolveChartTextTheme(extras, theme), theme);
  if (
    !chart.styleId &&
    !chart.frame?.gradientXml &&
    !chart.frame?.fillSchemeXml &&
    !chart.plotFrame?.gradientXml &&
    !chart.plotFrame?.fillSchemeXml &&
    !chart.surface3D &&
    !chart.series.some(
      (series) => series.schemeColor !== undefined || series.varyColors || series.pointOutlines,
    )
  )
    return chart;
  const seriesPalette = chart.styleId
    ? builtInChartPalette(chart.styleId, chart.series.length, theme)
    : [];
  const accents = Array.from({ length: 6 }, (_, i) => theme.get(`accent${i + 1}`));
  const plotBackground = chart.styleId ? builtInPlotBackground(chart.styleId, theme) : undefined;
  const effects = chart.styleId ? builtInChartEffects(chart.styleId) : undefined;
  const walls3D = chart.styleId ? builtIn3DWalls(chart.styleId, theme) : undefined;
  return {
    ...chart,
    ...(chart.styleId
      ? {
          styleSurface: {
            ...builtInChartSurface(chart.styleId, theme),
            ...(plotBackground ? { plotBackground } : {}),
            ...(effects ? { effects } : {}),
            ...(walls3D ? { walls3D } : {}),
          },
        }
      : {}),
    ...(chart.surface3D ? { surface3D: resolveChart3DSurfaceTheme(chart.surface3D, theme) } : {}),
    ...(chart.frame ? { frame: resolveChartFrameTheme(chart.frame, theme) } : {}),
    ...(chart.plotFrame ? { plotFrame: resolveChartFrameTheme(chart.plotFrame, theme) } : {}),
    series: chart.series.map((series, index) => {
      const color = resolveSeriesSchemeColor(series, theme);
      const styleColor = seriesPalette[index];
      const pointPalette = chartPointPalette(chart, series, theme, accents);
      return {
        ...series,
        ...(color ? { color } : {}),
        ...(styleColor ? { styleColor } : {}),
        ...(pointPalette ? { pointPalette } : {}),
        ...(series.pointOutlines
          ? { pointOutlines: resolveChartPointOutlineTheme(series.pointOutlines, theme) }
          : {}),
      };
    }),
  };
}
