import { extractSolidFillHex } from "../office-chart-format.js";
import type { ChartBounds } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { resolveLinearGradientFill } from "../pptx/pptx-gradient-path.js";
import { parseGradientFill } from "../pptx/pptx-theme.js";
import type { PptxGradientFill } from "../pptx/pptx-types.js";
import type { OoxmlChart } from "./chart-types.js";

export interface ChartOutline {
  strokeWidth?: number;
  strokeColor?: string;
  noStroke?: true;
}

export interface ChartFrame extends ChartOutline {
  rounded?: true;
  fillColor?: string;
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
  const shape = chartShapeProperties(xml) ?? "";
  const outline = readChartOutline(shape);
  const fill = matchBalancedTags(shape, ["a:solidFill", "a:gradFill", "a:noFill", "a:ln"]).find(
    ({ tag }) => tag !== "a:ln",
  );
  const fillColor = fill?.tag === "a:solidFill" ? extractSolidFillHex(fill.full) : undefined;
  if (!outline && !rounded && !fill) return undefined;
  const gradientXml = fill?.tag === "a:gradFill" ? fill.full : undefined;
  const gradient = gradientXml ? parseGradientFill(gradientXml, new Map()) : undefined;
  return {
    ...outline,
    ...(gradientXml ? { gradientXml } : {}),
    ...(gradient ? { gradient } : {}),
    ...(rounded ? { rounded: true } : {}),
    ...(fillColor ? { fillColor } : {}),
    ...(fill?.tag === "a:noFill" ? { noFill: true } : {}),
  };
}

export function readChartOutline(shape: string): ChartOutline | undefined {
  const line = matchBalancedTags(shape, ["a:ln"])[0];
  if (!line) return undefined;
  const width = Number(/\bw\s*=\s*["'](\d+)["']/.exec(line?.attrs ?? "")?.[1]);
  const color = extractSolidFillHex(line?.body ?? "");
  const noStroke = matchBalancedTags(line?.body ?? "", ["a:noFill"])[0];
  return {
    ...(Number.isFinite(width) ? { strokeWidth: Math.min(1584000, width) / 12700 } : {}),
    ...(color ? { strokeColor: color } : {}),
    ...(noStroke ? { noStroke: true } : {}),
  };
}

export function resolveChartFrameTheme(
  frame: ChartFrame,
  theme: ReadonlyMap<string, string>,
): ChartFrame {
  if (!frame.gradientXml) return frame;
  const gradient = parseGradientFill(frame.gradientXml, new Map(theme));
  return gradient ? { ...frame, gradient } : frame;
}

export function styleChartText(chart: OoxmlChart): OoxmlChart {
  const color = chart.styleSurface?.foreground;
  const frame = chart.frame;
  if (
    !color ||
    chart.textAppearance?.color ||
    frame?.fillColor ||
    frame?.gradientXml ||
    frame?.noFill
  )
    return chart;
  return { ...chart, textAppearance: { ...chart.textAppearance, color } };
}

function chartFramePaint(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  frame?: ChartFrame,
  defaultFill = "#ffffff",
): string | CanvasGradient | CanvasPattern {
  const gradient = frame?.gradient;
  if (!gradient) return frame?.fillColor ?? defaultFill;
  if (gradient.path || gradient.tileRect) return gradient.stops[0]?.color ?? "#ffffff";
  return resolveLinearGradientFill(ctx, gradient, bounds.x, bounds.y, bounds.width, bounds.height);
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
