import type { PlotRect } from "../office-chart-axes.js";
import { extractSolidFillHex } from "../office-chart-format.js";
import type { ChartBounds } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { resolvePatternFillStyle } from "../pptx/pptx-color-utils.js";
import { findDirectXmlChildren } from "../pptx/pptx-font-utils.js";
import { resolveLinearGradientFill } from "../pptx/pptx-gradient-path.js";
import { parseGradientFill, parsePatternFill, resolveDrawingColor } from "../pptx/pptx-theme.js";
import type { PptxGradientFill, PptxPatternFill } from "../pptx/pptx-types.js";
import type { OoxmlChart } from "./chart-types.js";

export interface ChartOutline {
  strokeWidth?: number;
  strokeColor?: string;
  strokePaint?: ChartFancyPaint;
  noStroke?: true;
}

export interface ChartFancyPaint {
  xml: string;
  gradient?: PptxGradientFill;
  pattern?: PptxPatternFill;
  blend?: string;
}

export function readChartFancyPaint(
  xml: string,
  theme: ReadonlyMap<string, string> = new Map(),
): ChartFancyPaint | undefined {
  const tag = matchBalancedTags(xml, [
    "a:gradFill",
    "a:pattFill",
    "a:solidFill",
    "a:noFill",
    "a:ln",
  ]).find(({ tag }) => tag !== "a:ln");
  if (tag?.tag === "a:gradFill") {
    const gradient = parseGradientFill(tag.full, new Map(theme));
    return { xml: tag.full, ...(gradient ? { gradient } : {}) };
  }
  if (tag?.tag === "a:pattFill") {
    const paint = parsePatternFill(tag.full, new Map(theme));
    return {
      xml: tag.full,
      ...(paint ? { pattern: paint.pattern, blend: paint.blendedColor } : {}),
    };
  }
  return undefined;
}

export function chartFancyPaintStyle(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  paint: ChartFancyPaint | undefined,
  fallback: string,
): string | CanvasGradient | CanvasPattern {
  if (paint?.gradient) return resolveChartGradient(ctx, paint.gradient, bounds);
  return paint?.pattern
    ? resolvePatternFillStyle(ctx, paint.pattern, paint.blend ?? fallback)
    : fallback;
}

export interface ChartFrame extends ChartOutline {
  rounded?: true;
  fillColor?: string;
  fillSchemeXml?: string;
  gradientXml?: string;
  gradient?: PptxGradientFill;
  noFill?: true;
}

export function chartShapeProperties(xml: string): string | undefined {
  return matchBalancedTags(xml, ["c:chart", "c:plotArea", "c:spPr", "c:extLst"]).find(
    ({ tag }) => tag === "c:spPr",
  )?.body;
}

export function readChartFrame(xml: string): ChartFrame | undefined {
  const corners = matchBalancedTags(xml, [
    "c:chart",
    "c:plotArea",
    "c:roundedCorners",
    "c:extLst",
  ]).find(({ tag }) => tag === "c:roundedCorners");
  const rounded = corners && !/\bval\s*=\s*["'](?:0|false)["']/.test(corners.attrs);
  return readFrameShape(chartShapeProperties(xml) ?? "", Boolean(rounded));
}

export function readChartPlotFrame(plotArea: string): ChartFrame | undefined {
  const shape = findDirectXmlChildren(plotArea).find(({ tag }) => tag === "c:spPr");
  return shape ? readFrameShape(shape.body, false) : undefined;
}

export function readFrameShape(shape: string, rounded: boolean): ChartFrame | undefined {
  const outline = readChartOutline(shape);
  const fill = matchBalancedTags(shape, ["a:solidFill", "a:gradFill", "a:noFill", "a:ln"]).find(
    ({ tag }) => tag !== "a:ln",
  );
  const fillColor = fill?.tag === "a:solidFill" ? extractSolidFillHex(fill.full) : undefined;
  const fillSchemeXml =
    fill?.tag === "a:solidFill" && !fillColor
      ? matchBalancedTags(fill.body, ["a:schemeClr"])[0]?.full
      : undefined;
  if (!outline && !rounded && !fill) return undefined;
  const gradientXml = fill?.tag === "a:gradFill" ? fill.full : undefined;
  const gradient = gradientXml ? parseGradientFill(gradientXml, new Map()) : undefined;
  return {
    ...outline,
    ...(gradientXml ? { gradientXml } : {}),
    ...(gradient ? { gradient } : {}),
    ...(rounded ? { rounded: true } : {}),
    ...(fillColor ? { fillColor } : {}),
    ...(fillSchemeXml ? { fillSchemeXml } : {}),
    ...(fill?.tag === "a:noFill" ? { noFill: true } : {}),
  };
}

export function readChartOutline(shape: string, fancy = false): ChartOutline | undefined {
  const line = matchBalancedTags(shape, ["a:ln"])[0];
  if (!line) return undefined;
  const width = Number(/\bw\s*=\s*["'](\d+)["']/.exec(line?.attrs ?? "")?.[1]);
  const color = extractSolidFillHex(line?.body ?? "");
  const noStroke = matchBalancedTags(line.body, ["a:noFill"])[0];
  const strokePaint = fancy ? readChartFancyPaint(line.body) : undefined;
  return {
    ...(Number.isFinite(width) ? { strokeWidth: Math.min(1584000, width) / 12700 } : {}),
    ...(!strokePaint && color ? { strokeColor: color } : {}),
    ...(strokePaint ? { strokePaint } : {}),
    ...(noStroke ? { noStroke: true } : {}),
  };
}

export function resolveChartPointOutlineTheme(
  points: NonNullable<OoxmlChart["series"][number]["pointOutlines"]>,
  theme: ReadonlyMap<string, string>,
): typeof points {
  return Object.fromEntries(
    Object.entries(points).map(([index, outline]) => {
      const strokePaint =
        outline.strokePaint && readChartFancyPaint(outline.strokePaint.xml, theme);
      return [index, strokePaint ? { ...outline, strokePaint } : outline];
    }),
  );
}

export function resolveChartFrameTheme(
  frame: ChartFrame,
  theme: ReadonlyMap<string, string>,
): ChartFrame {
  if (frame.gradientXml) {
    const gradient = parseGradientFill(frame.gradientXml, new Map(theme));
    return gradient ? { ...frame, gradient } : frame;
  }
  if (frame.fillSchemeXml) {
    const fillColor = resolveDrawingColor(frame.fillSchemeXml, new Map(theme));
    if (fillColor) return { ...frame, fillColor };
  }
  return frame;
}

export function styleChartText(chart: OoxmlChart): OoxmlChart {
  const color = chart.styleSurface?.foreground;
  const frame = chart.frame;
  if (
    !color ||
    chart.textAppearance?.color ||
    frame?.fillColor ||
    frame?.fillSchemeXml ||
    frame?.gradientXml ||
    frame?.noFill
  )
    return chart;
  return { ...chart, textAppearance: { ...chart.textAppearance, color } };
}

type ChartPaintContext = CanvasRenderingContext2D & {
  createChartPathGradient?: (gradient: PptxGradientFill, bounds: ChartBounds) => CanvasGradient;
};

export function resolveChartGradient(
  ctx: ChartPaintContext,
  gradient: PptxGradientFill,
  bounds: ChartBounds,
): string | CanvasGradient | CanvasPattern {
  const first = gradient.stops[0]?.color ?? "#ffffff";
  if (gradient.stops.length < 2 || gradient.tileRect) return first;
  if (gradient.path && ctx.createChartPathGradient)
    return ctx.createChartPathGradient(gradient, bounds);
  const { x, y, width, height } = bounds;
  return resolveLinearGradientFill(ctx, gradient, x, y, width, height);
}

export function chartFramePaint(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  frame?: ChartFrame,
  defaultFill = "#ffffff",
): string | CanvasGradient | CanvasPattern {
  const gradient = frame?.gradient;
  if (!gradient) return frame?.fillColor ?? defaultFill;
  return resolveChartGradient(ctx, gradient, bounds);
}

export function drawChartFrame(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  frame?: ChartFrame,
  defaultFill?: string,
): void {
  const { x, y, width, height } = bounds;
  const outline = frame?.strokeWidth ?? 1;
  const drawStroke = !frame?.noStroke && outline > 0;
  ctx.fillStyle = chartFramePaint(ctx, bounds, frame, defaultFill);
  ctx.strokeStyle = frame?.strokeColor ?? "#cbd5e1";
  ctx.lineWidth = outline || 1;
  if (frame?.rounded && typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, Math.min(12, width / 8, height / 8));
    if (!frame.noFill) ctx.fill();
    if (drawStroke) ctx.stroke();
    return;
  }
  if (!frame?.noFill) ctx.fillRect(x, y, width, height);
  if (drawStroke) ctx.strokeRect(x, y, width, height);
}

export function drawChartPlotFrame(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plot: PlotRect,
): void {
  const frame = chart.plotFrame;
  const inherited = chart.styleSurface?.plotBackground;
  const hasFill =
    frame?.fillColor !== undefined || frame?.gradient !== undefined || inherited !== undefined;
  const hasOutline =
    !frame?.noStroke && (frame?.strokeColor !== undefined || frame?.strokeWidth !== undefined);
  if (!hasFill && !hasOutline) return;
  const bounds = { x: plot.x, y: plot.y, width: plot.w, height: plot.h };
  ctx.save();
  drawChartFrame(
    ctx,
    bounds,
    {
      ...frame,
      noFill: frame?.noFill || !hasFill ? true : undefined,
      noStroke: hasOutline ? undefined : true,
    },
    inherited,
  );
  ctx.restore();
}

/** A rectangular outline with square joins and an oppositely wound inner cutout. */
export function drawFancyChartOutline(
  ctx: CanvasRenderingContext2D,
  inner: ChartBounds,
  paint: ChartFancyPaint,
  width: number,
  fallback: string,
): void {
  const half = width / 2;
  const x = inner.x - half;
  const y = inner.y - half;
  const w = inner.width + width;
  const h = inner.height + width;
  ctx.fillStyle = chartFancyPaintStyle(ctx, { x, y, width: w, height: h }, paint, fallback);
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  if (w > 2 * width && h > 2 * width)
    ctx.rect(x + w - width, y + width, 2 * width - w, h - 2 * width);
  ctx.fill();
}

const KAPPA = (4 * (Math.SQRT2 - 1)) / 3;

function contourExtent(start: number, size: number, from: number, to: number, radius: number) {
  const innerStart = start + size * from;
  const innerEnd = Math.max(innerStart, start + size * (1 - to));
  const leading = size * Math.max(0, from) * radius;
  const trailing = size * Math.max(0, to) * radius;
  return [innerStart, innerEnd, leading, trailing] as const;
}

/** Iso-distance contour around fillToRect, matching the circular or rectangular Canvas paint. */
export function pdfGradientContour(
  bounds: ChartBounds,
  path: NonNullable<PptxGradientFill["path"]>,
  radius: number,
  point: (x: number, y: number) => string,
): string {
  const [x0, x1, dl, dr] = contourExtent(bounds.x, bounds.width, path.l, path.r, radius);
  const [y0, y1, dt, db] = contourExtent(bounds.y, bounds.height, path.t, path.b, radius);
  const left = x0 - dl;
  const right = x1 + dr;
  const top = y0 - dt;
  const bottom = y1 + db;
  const m = (x: number, y: number) => `${point(x, y)} m`;
  const l = (x: number, y: number) => `${point(x, y)} l`;
  if (path.kind === "rect") {
    return `${m(left, top)} ${l(right, top)} ${l(right, bottom)} ${l(left, bottom)} h`;
  }
  const c = (x: number, y: number, u: number, v: number, a: number, b: number) =>
    `${point(x, y)} ${point(u, v)} ${point(a, b)} c`;
  return [
    m(x0, top),
    l(x1, top),
    c(x1 + KAPPA * dr, top, right, y0 - KAPPA * dt, right, y0),
    l(right, y1),
    c(right, y1 + KAPPA * db, x1 + KAPPA * dr, bottom, x1, bottom),
    l(x0, bottom),
    c(x0 - KAPPA * dl, bottom, left, y1 + KAPPA * db, left, y1),
    l(left, y0),
    c(left, y0 - KAPPA * dt, x0 - KAPPA * dl, top, x0, top),
    "h",
  ].join(" ");
}
