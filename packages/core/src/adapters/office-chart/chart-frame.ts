import { extractSolidFillHex } from "../office-chart-format.js";
import type { ChartBounds } from "../office-chart-geometry.js";
import { matchBalancedTags } from "../office-xml-balance.js";

export interface ChartFrame {
  rounded?: true;
  strokeWidth?: number;
  strokeColor?: string;
  noStroke?: true;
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
  const line = matchBalancedTags(chartShapeProperties(xml) ?? "", ["a:ln"])[0];
  if (!line && !rounded) return undefined;
  const width = Number(/\bw\s*=\s*["'](\d+)["']/.exec(line?.attrs ?? "")?.[1]);
  const color = extractSolidFillHex(line?.body ?? "");
  const noStroke = matchBalancedTags(line?.body ?? "", ["a:noFill"])[0];
  return {
    ...(rounded ? { rounded: true } : {}),
    ...(Number.isFinite(width) ? { strokeWidth: Math.min(1584000, width) / 12700 } : {}),
    ...(color ? { strokeColor: color } : {}),
    ...(noStroke ? { noStroke: true } : {}),
  };
}

export function drawChartFrame(
  ctx: CanvasRenderingContext2D,
  { x, y, width, height }: ChartBounds,
  frame?: ChartFrame,
): void {
  const outline = frame?.strokeWidth ?? 1;
  const drawStroke = !frame?.noStroke && outline > 0;
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = frame?.strokeColor ?? "#cbd5e1";
  ctx.lineWidth = outline || 1;
  if (frame?.rounded && typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, Math.min(12, width / 8, height / 8));
    ctx.fill();
    if (drawStroke) ctx.stroke();
    return;
  }
  ctx.fillRect(x, y, width, height);
  if (drawStroke) ctx.strokeRect(x, y, width, height);
}
