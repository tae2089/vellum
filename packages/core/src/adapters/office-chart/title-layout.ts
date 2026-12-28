import { estimateTextWidth, truncateWithEllipsis } from "../office-chart-format.js";
import type { ChartBounds } from "../office-chart-geometry.js";
import { type ChartTextAppearance, chartTitleFont } from "./chart-text-appearance.js";
import type { ChartTitleRun } from "./chart-title.js";
import type { OoxmlChart } from "./chart-types.js";

const FONT_SIZE = 12;

export interface ChartTitleLayout {
  lines: string[];
  extraTop: number;
  font?: string;
  color?: string;
  lineHeight?: number;
  styledLines?: TitleRow[];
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
  chart: OoxmlChart,
  bounds: ChartBounds,
): ChartTitleLayout {
  const { title, textAppearance: style, titleRuns: rich } = chart;
  if (rich) return planRichChartTitle(ctx, rich, bounds, style);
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
  if (title.styledLines) {
    drawRichChartTitle(ctx, bounds, title.styledLines, title.lineHeight ?? 14);
    return;
  }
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

interface TitlePaint {
  font: string;
  color: string;
  size: number;
}
interface TitlePiece extends TitlePaint {
  text: string;
  width: number;
}
interface TitleRow {
  runs: TitlePiece[];
  width: number;
}

function paintForTitle(
  base: ChartTextAppearance | undefined,
  run: ChartTextAppearance | undefined,
  maxSize: number,
): TitlePaint {
  const style = { ...base, ...run };
  const size = Math.min(maxSize, style.size ?? FONT_SIZE);
  return { font: chartTitleFont(size, style), color: style.color ?? "#0f172a", size };
}

function addTitleToken(row: TitleRow, text: string, width: number, paint: TitlePaint): void {
  const previous = row.runs.at(-1);
  if (previous && previous.font === paint.font && previous.color === paint.color) {
    previous.text += text;
    previous.width += width;
  } else row.runs.push({ ...paint, text, width });
  row.width += width;
}

function appendTitleWord(
  ctx: CanvasRenderingContext2D,
  rows: TitleRow[],
  word: string,
  paint: TitlePaint,
  width: number,
  maxLines: number,
): void {
  const fullWidth = estimateTextWidth(word, paint.size, ctx);
  const tokens = fullWidth <= width ? [word] : Array.from(word);
  for (const token of tokens) {
    let row = rows.at(-1);
    if (!row || rows.length > maxLines) return;
    const size = Math.min(width, estimateTextWidth(token, paint.size, ctx));
    if (row.width + size > width) {
      row = { runs: [], width: 0 };
      rows.push(row);
    }
    addTitleToken(row, token, size, paint);
  }
}

function addRichParagraph(
  ctx: CanvasRenderingContext2D,
  rows: TitleRow[],
  paragraph: readonly ChartTitleRun[],
  width: number,
  maxLines: number,
  maxSize: number,
  base?: ChartTextAppearance,
): void {
  rows.push({ runs: [], width: 0 });
  for (const run of paragraph) {
    const paint = paintForTitle(base, run.style, maxSize);
    ctx.font = paint.font;
    for (const token of run.text.slice(0, 16000).match(/\S+|\s+/gu) ?? []) {
      if (rows.length > maxLines) return;
      if (/^\s+$/.test(token)) {
        const row = rows.at(-1);
        const space = estimateTextWidth(" ", paint.size, ctx);
        if (row?.width && row.width + space <= width) addTitleToken(row, " ", space, paint);
      } else appendTitleWord(ctx, rows, token, paint, width, maxLines);
    }
  }
}

function largestTitleSize(
  paragraphs: readonly ChartTitleRun[][],
  base: ChartTextAppearance | undefined,
  sizeLimit: number,
): number {
  let size = base?.size ?? FONT_SIZE;
  for (const row of paragraphs) for (const run of row) size = Math.max(size, run.style?.size ?? 0);
  return Math.min(sizeLimit, size);
}

function planRichChartTitle(
  ctx: CanvasRenderingContext2D,
  paragraphs: readonly ChartTitleRun[][],
  bounds: ChartBounds,
  base?: ChartTextAppearance,
): ChartTitleLayout {
  const maxSize = Math.min(32, Math.max(FONT_SIZE, bounds.height / 4));
  const size = largestTitleSize(paragraphs, base, maxSize);
  const lineHeight = size + 2;
  const maxLines = Math.max(1, Math.min(6, Math.floor((bounds.height * 0.36) / lineHeight)));
  const width = Math.max(12, bounds.width - 16);
  const rows: TitleRow[] = [];
  ctx.save();
  for (const paragraph of paragraphs) {
    if (rows.length >= maxLines) break;
    addRichParagraph(ctx, rows, paragraph, width, maxLines, maxSize, base);
  }
  ctx.restore();
  const styledLines = rows.slice(0, maxLines);
  return {
    lines: [],
    styledLines,
    lineHeight,
    extraTop: Math.max(0, styledLines.length - 1) * lineHeight + Math.max(0, size - FONT_SIZE),
  };
}

function drawRichChartTitle(
  ctx: CanvasRenderingContext2D,
  bounds: ChartBounds,
  lines: readonly TitleRow[],
  lineHeight: number,
): void {
  ctx.textAlign = "left";
  for (const [i, line] of lines.entries()) {
    let x = bounds.x + (bounds.width - line.width) / 2;
    for (const run of line.runs) {
      ctx.fillStyle = run.color;
      ctx.font = run.font;
      ctx.fillText(run.text, x, bounds.y + 1 + (i + 1) * lineHeight, run.width);
      x += run.width;
    }
  }
}
