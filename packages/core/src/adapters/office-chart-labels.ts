import { categoryPointX, horizontalCategorySlot } from "./office-chart/axis-crossing.js";
import { categoryGroupPadding, drawGroupedCategoryLabels } from "./office-chart/category-levels.js";
import { dateCategoryFraction } from "./office-chart/date-categories.js";
import type { AxisDrawOptions, PlotRect } from "./office-chart-axes.js";
import {
  estimateTextWidth,
  formatChartCategory,
  truncateWithEllipsis,
  wrapLabelTwoLines,
} from "./office-chart-format.js";

export interface CategoryLabelLayout {
  labels: string[];
  categoryLevels?: string[][];
  mode: "horizontal" | "wrapped" | "rotated" | "multiline";
  lineChunks?: string[][];
  wrappedLines?: Array<[string, string] | null>;
  autoStride?: number;
  rotation?: number;
  maxRotatedHeight: number;
  maxRotatedLen: number;
}

const ROTATE_RAD = (38 * Math.PI) / 180;
export const AXIS_LABEL_FONT_SIZE = 9;

function explicitRotationLayout(
  labels: string[],
  maxW: number,
  slotWidth: number,
  rotation: number,
  stride?: number,
): CategoryLabelLayout {
  const maxRotatedLen = Math.min(82, Math.max(42, maxW));
  const sine = Math.abs(Math.sin(rotation));
  const cosine = Math.abs(Math.cos(rotation));
  const projectedWidth = maxRotatedLen * cosine + AXIS_LABEL_FONT_SIZE * sine;
  const autoStride = Math.ceil((projectedWidth + 4) / Math.max(0.1, slotWidth));
  return {
    labels,
    mode: "rotated",
    rotation,
    maxRotatedLen,
    maxRotatedHeight: Math.ceil(maxRotatedLen * sine + AXIS_LABEL_FONT_SIZE * cosine) + 10,
    ...(stride === undefined && autoStride > 1 ? { autoStride } : {}),
  };
}

function savedCategoryLines(
  labels: string[],
  slotWidth: number,
  ctx?: CanvasRenderingContext2D,
  stride?: number,
): CategoryLabelLayout | undefined {
  if (!labels.some((label) => /[\r\n]/.test(label))) return undefined;
  const lineChunks = labels.map((label) => label.split(/\r\n?|\n/, 6));
  let widest = 0;
  let lineCount = 1;
  for (const lines of lineChunks) {
    lineCount = Math.max(lineCount, lines.length);
    for (const line of lines)
      widest = Math.max(widest, estimateTextWidth(line, AXIS_LABEL_FONT_SIZE, ctx));
  }
  const autoStride = Math.ceil((widest + 4) / Math.max(0.1, slotWidth));
  return {
    labels,
    mode: "multiline",
    lineChunks,
    maxRotatedLen: widest,
    maxRotatedHeight: 10 * lineCount + 4,
    ...(stride === undefined && autoStride > 1 ? { autoStride } : {}),
  };
}

/** Plans non-overlapping horizontal, 2-line wrapped, or rotated category label rendering (#1601, #1602). */
function planLeafCategoryLayout(
  cats: readonly string[],
  plotW: number,
  catFmt: string | undefined,
  date1904: boolean,
  ctx?: CanvasRenderingContext2D,
  specifiedStride?: number,
  rotation?: number,
): CategoryLabelLayout {
  const stride = specifiedStride ?? 1;
  const labels = cats.map((raw, i) =>
    i % stride === 0 ? formatChartCategory(raw, catFmt, date1904) : "",
  );
  if (labels.length === 0) {
    return { labels, mode: "horizontal", maxRotatedHeight: 14, maxRotatedLen: 40 };
  }
  const slotW = (plotW * Math.min(stride, labels.length)) / labels.length;
  const explicitLines = !rotation && savedCategoryLines(labels, slotW, ctx, specifiedStride);
  if (explicitLines) return explicitLines;
  const maxAllowed = Math.max(12, slotW - 4);
  const widths = labels.map((l) => estimateTextWidth(l, AXIS_LABEL_FONT_SIZE, ctx));
  const maxW = Math.max(0, ...widths);
  if (rotation) return explicitRotationLayout(labels, maxW, slotW, rotation, specifiedStride);
  if (rotation === 0 || maxW <= maxAllowed) {
    const autoStride = Math.ceil((maxW + 4) / Math.max(0.1, slotW));
    return {
      labels,
      mode: "horizontal",
      ...(specifiedStride === undefined && autoStride > 1 ? { autoStride } : {}),
      maxRotatedHeight: 14,
      maxRotatedLen: maxW,
    };
  }
  if (slotW >= 34) {
    const wrapped = labels.map((l) => wrapLabelTwoLines(l, maxAllowed, AXIS_LABEL_FONT_SIZE, ctx));
    const allFit = wrapped.every((w, i) => w !== null || (widths[i] ?? 0) <= maxAllowed);
    if (allFit) {
      return {
        labels,
        mode: "wrapped",
        wrappedLines: wrapped,
        maxRotatedHeight: 24,
        maxRotatedLen: maxW,
      };
    }
  }
  const maxRotatedLen = Math.min(82, Math.max(42, maxW));
  const maxRotatedHeight = Math.min(58, Math.ceil(maxRotatedLen * Math.sin(ROTATE_RAD)) + 10);
  return { labels, mode: "rotated", maxRotatedHeight, maxRotatedLen };
}

function drawWrappedCategoryLabels(
  ctx: CanvasRenderingContext2D,
  plot: { x: number; y: number; w: number; h: number },
  labels: readonly string[],
  wrappedLines: readonly ([string, string] | null)[],
  midCategory: boolean,
  stride: number,
  reversed: boolean,
): void {
  ctx.textAlign = "center";
  for (let i = 0; i < labels.length; i += stride) {
    const cx = categoryPointX(plot, i, labels.length, midCategory, reversed);
    const pair = wrappedLines[i];
    if (pair) {
      ctx.fillText(pair[0], cx, plot.y + plot.h + 10);
      ctx.fillText(pair[1], cx, plot.y + plot.h + 20);
    } else {
      ctx.fillText(labels[i] ?? "", cx, plot.y + plot.h + 14);
    }
  }
}

type CategoryLabelArea = { x: number; right: number; bottom: number };

export function reserveRotatedCategoryPadding(
  layout: CategoryLabelLayout | undefined,
  side: { padLeft: number; padRight: number },
  width: number,
): { padLeft: number; padRight: number } {
  if (layout?.mode !== "rotated") return side;
  const rotation = layout.rotation ?? -ROTATE_RAD;
  const extra = Math.min(width * 0.38, layout.maxRotatedLen * Math.abs(Math.cos(rotation)) + 6);
  return rotation < 0
    ? { ...side, padLeft: Math.max(side.padLeft, extra) }
    : { ...side, padRight: Math.max(side.padRight, extra) };
}

function rotatedLabelLimit(
  maxLen: number,
  x: number,
  y: number,
  rotation: number,
  area?: CategoryLabelArea,
): number {
  if (!area) return maxLen;
  const side = rotation < 0 ? x - area.x : area.right - x;
  const across = (side - 5) / Math.max(0.01, Math.abs(Math.cos(rotation)));
  const down = (area.bottom - y - 5) / Math.max(0.01, Math.abs(Math.sin(rotation)));
  return Math.min(maxLen, across, down);
}

export function planCategoryLabelLayout(
  cats: readonly string[],
  width: number,
  fmt: string | undefined,
  date1904: boolean,
  ctx?: CanvasRenderingContext2D,
  stride?: number,
  rotation?: number,
  categoryLevels?: string[][],
): CategoryLabelLayout {
  const base = planLeafCategoryLayout(cats, width, fmt, date1904, ctx, stride, rotation);
  return categoryLevels?.length ? { ...base, categoryLevels } : base;
}

function categoryLabelArea(options?: AxisDrawOptions): CategoryLabelArea | undefined {
  const bounds = options?.bounds;
  if (!bounds) return undefined;
  const bottomInset =
    (options.hasLegend ? 20 : 3) + (options.catTitle ? 14 : 0) + (options.legendExtraBottom ?? 0);
  return {
    x: bounds.x,
    right: bounds.x + bounds.width,
    bottom: bounds.y + bounds.height - bottomInset,
  };
}

function drawRotatedCategoryLabels(
  ctx: CanvasRenderingContext2D,
  plot: { x: number; y: number; w: number; h: number },
  labels: readonly string[],
  maxRotatedLen: number,
  midCategory: boolean,
  specifiedStride: number | undefined,
  reversed: boolean,
  rotation: number,
  area?: CategoryLabelArea,
): void {
  const step = plot.w / labels.length;
  const stride = specifiedStride ?? (step < 14 ? Math.ceil(14 / Math.max(1, step)) : 1);
  for (let i = 0; i < labels.length; i += stride) {
    const cx = categoryPointX(plot, i, labels.length, midCategory, reversed);
    const cy = plot.y + plot.h + 6;
    const limit = rotatedLabelLimit(maxRotatedLen, cx, cy, rotation, area);
    if (limit < AXIS_LABEL_FONT_SIZE) continue;
    const text = truncateWithEllipsis(labels[i] ?? "", limit, AXIS_LABEL_FONT_SIZE, ctx);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rotation);
    ctx.textAlign = rotation > 0 ? "left" : "right";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
}

function drawSavedCategoryLines(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  rows: readonly string[][],
  stride: number,
  midCategory: boolean,
  reversed: boolean,
): void {
  const maxWidth = Math.max(10, (plot.w * Math.min(stride, rows.length)) / rows.length - 3);
  ctx.textAlign = "center";
  for (let i = 0; i < rows.length; i += stride) {
    const cx = categoryPointX(plot, i, rows.length, midCategory, reversed);
    for (const [lineIndex, line] of (rows[i] ?? []).entries()) {
      const text = truncateWithEllipsis(line, maxWidth, AXIS_LABEL_FONT_SIZE, ctx);
      ctx.fillText(text, cx, plot.y + plot.h + 11 + 10 * lineIndex);
    }
  }
}

/** Draws vertical-chart category labels using horizontal, wrapped, or rotated layout without overlap. */
export function drawVerticalCategoryLabels(
  ctx: CanvasRenderingContext2D,
  plot: { x: number; y: number; w: number; h: number },
  layout: CategoryLabelLayout,
  midCategory = false,
  specifiedStride?: number,
  reversed = false,
  options?: AxisDrawOptions,
): void {
  const { labels, mode, wrappedLines, maxRotatedLen } = layout;
  if (labels.length === 0) return;
  const canRotate = typeof ctx.translate === "function" && typeof ctx.rotate === "function";
  ctx.fillStyle = options?.textColor ?? "#475569";
  ctx.font = `400 ${AXIS_LABEL_FONT_SIZE}px system-ui, sans-serif`;

  const stride = specifiedStride ?? layout.autoStride ?? 1;
  drawGroupedCategoryLabels(ctx, plot, layout, options);
  const area = categoryLabelArea(options);
  if (area) area.bottom -= categoryGroupPadding(layout);
  const labelRoom = area ? area.bottom - plot.y - plot.h : Infinity;
  if (labelRoom < 11) return;
  if (
    layout.lineChunks &&
    labelRoom >=
      11 + (layout.lineChunks.reduce((count, lines) => Math.max(count, lines.length), 1) - 1) * 10
  ) {
    drawSavedCategoryLines(ctx, plot, layout.lineChunks, stride, midCategory, reversed);
    return;
  }
  if (mode === "wrapped" && wrappedLines && labelRoom >= 21) {
    drawWrappedCategoryLabels(ctx, plot, labels, wrappedLines, midCategory, stride, reversed);
    return;
  }
  if (mode === "rotated" && canRotate) {
    drawRotatedCategoryLabels(
      ctx,
      plot,
      labels,
      maxRotatedLen,
      midCategory,
      specifiedStride ?? layout.autoStride,
      reversed,
      layout.rotation ?? -ROTATE_RAD,
      area,
    );
    return;
  }

  const step = plot.w / labels.length;
  ctx.textAlign = "center";
  const maxWidth = Math.max(10, step * Math.min(stride, labels.length) - 3);
  for (let i = 0; i < labels.length; i += stride) {
    const cx = categoryPointX(plot, i, labels.length, midCategory, reversed);
    const text = truncateWithEllipsis(labels[i] ?? "", maxWidth, AXIS_LABEL_FONT_SIZE, ctx);
    ctx.fillText(text, cx, plot.y + plot.h + 11);
  }
}

function drawHorizontalLabelLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  baseline: number,
  width: number,
  slotHeight: number,
): void {
  const maxLines = Math.min(6, Math.max(1, Math.floor(slotHeight / 10)));
  const lines = text.split(/\r\n?|\n/, maxLines + 1);
  const drawn = Math.min(maxLines, lines.length);
  for (let i = 0; i < drawn; i++) {
    const raw = lines[i] ?? "";
    const label = i === drawn - 1 && lines.length > drawn ? `${raw}…` : raw;
    const y = baseline + (i - (drawn - 1) / 2) * 10;
    ctx.fillText(truncateWithEllipsis(label, width, AXIS_LABEL_FONT_SIZE, ctx), x, y);
  }
}

export function drawHorizontalCategoryLabels(
  ctx: CanvasRenderingContext2D,
  cats: readonly string[],
  plot: PlotRect,
  options?: AxisDrawOptions,
): void {
  const { x, y, h } = plot;
  if (cats.length > 0 && !options?.hideCategoryLabels) {
    ctx.textAlign = "right";
    const maxW = Math.max(18, x - (options?.bounds?.x ?? 0) - 8);
    const stride = options?.categoryAxis?.tickLblSkip ?? 1;
    for (let i = 0; i < cats.length; i += stride) {
      const formatted = formatChartCategory(
        cats[i] ?? "",
        options?.catFmt,
        options?.date1904 ?? false,
      );
      const position =
        dateCategoryFraction(plot.dateScale, i, options?.categoryOrientation !== "maxMin") ??
        (horizontalCategorySlot(i, cats.length, options?.categoryOrientation) + 0.5) / cats.length;
      drawHorizontalLabelLines(ctx, formatted, x - 4, y + position * h + 3, maxW, h / cats.length);
    }
  }
}

/** Draws an axis title centered at `(cx, cy)`, rotating if supported by the canvas context. */
export function drawAxisTitleText(
  ctx: CanvasRenderingContext2D,
  title: string,
  cx: number,
  cy: number,
  rotationRad: number,
): void {
  ctx.save();
  ctx.fillStyle = "#334155";
  ctx.font = "600 9px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (
    rotationRad !== 0 &&
    typeof ctx.translate === "function" &&
    typeof ctx.rotate === "function"
  ) {
    ctx.translate(cx, cy);
    ctx.rotate(rotationRad);
    ctx.fillText(title, 0, 0);
  } else {
    ctx.fillText(title, cx, cy);
  }
  ctx.restore();
}
