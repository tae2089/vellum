import { estimateTextWidth, truncateWithEllipsis } from "../office-chart-format.js";
import type { ChartBounds } from "../office-chart-geometry.js";
import { type ChartTextAppearance, chartTitleFont } from "./chart-text-appearance.js";

const FONT_SIZE = 12;

export interface ChartTitleLayout {
  lines: string[];
  extraTop: number;
  font?: string;
  color?: string;
  lineHeight?: number;
}

function splitToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  size: number,
): [string, string] {
  const points = Array.from(text);
  let left = 1;
  let right = points.length;
  while (left < right) {
    const mid = Math.ceil((left + right) / 2);
    if (estimateTextWidth(points.slice(0, mid).join(""), size, ctx) <= width) left = mid;
    else right = mid - 1;
  }
  let stop = left;
  if (left < points.length && !/\s/.test(points[left] ?? "")) {
    for (let i = left - 1; i > 0; i--) {
      if (!/\s/.test(points[i] ?? "")) continue;
      stop = i;
      break;
    }
  }
  return [points.slice(0, stop).join("").trimEnd(), points.slice(stop).join("").trimStart()];
}

export function planChartTitle(
  ctx: CanvasRenderingContext2D,
  title: string | undefined,
  bounds: ChartBounds,
  style?: ChartTextAppearance,
): ChartTitleLayout {
  if (!title) return { lines: [], extraTop: 0 };
  const width = Math.max(12, bounds.width - 16);
  const size = Math.min(
    Math.max(FONT_SIZE, bounds.height / 4),
    Math.min(style?.size ?? FONT_SIZE, 32),
  );
  const lineHeight = size + 2;
  const font = chartTitleFont(size, style);
  const maxLines = Math.max(1, Math.min(6, Math.floor((bounds.height * 0.36) / lineHeight)));
  const paragraphs = title.slice(0, 16000).split(/\r?\n/);
  const lines: string[] = [];
  ctx.save();
  ctx.font = font;
  for (const [i, paragraph] of paragraphs.entries()) {
    let remaining = paragraph.trim();
    do {
      const [line, tail] = splitToWidth(ctx, remaining, width, size);
      remaining = tail;
      const final = lines.length === maxLines - 1;
      const more = Boolean(remaining || i < paragraphs.length - 1 || title.length > 16000);
      lines.push(final && more ? truncateWithEllipsis(`${line}…`, width, size, ctx) : line);
      if (final) break;
    } while (remaining);
    if (lines.length === maxLines) break;
  }
  ctx.restore();
  return {
    lines,
    extraTop: Math.max(0, lines.length - 1) * lineHeight + Math.max(0, size - FONT_SIZE),
    font,
    lineHeight,
    color: style?.color ?? "#0f172a",
  };
}

export function drawChartTitle(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  title: ChartTitleLayout,
): void {
  if (!title.lines.length) return;
  ctx.fillStyle = title.color ?? "#0f172a";
  ctx.font = title.font ?? chartTitleFont(FONT_SIZE);
  ctx.textAlign = "center";
  for (const [i, line] of title.lines.entries()) {
    ctx.fillText(
      line,
      bounds.x + bounds.width / 2,
      bounds.y + 1 + (i + 1) * (title.lineHeight ?? 14),
      Math.max(12, bounds.width - 16),
    );
  }
  ctx.textAlign = "left";
}
