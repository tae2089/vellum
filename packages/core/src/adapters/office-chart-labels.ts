import { categoryPointX } from "./office-chart/axis-crossing.js";
import {
  estimateTextWidth,
  formatChartCategory,
  truncateWithEllipsis,
  wrapLabelTwoLines,
} from "./office-chart-format.js";

export interface CategoryLabelLayout {
  labels: string[];
  mode: "horizontal" | "wrapped" | "rotated";
  wrappedLines?: Array<[string, string] | null>;
  maxRotatedHeight: number;
  maxRotatedLen: number;
}

const ROTATE_RAD = (38 * Math.PI) / 180;
export const AXIS_LABEL_FONT_SIZE = 9;

/** Plans non-overlapping horizontal, 2-line wrapped, or rotated category label rendering (#1601, #1602). */
export function planCategoryLabelLayout(
  cats: readonly string[],
  plotW: number,
  catFmt: string | undefined,
  date1904: boolean,
  ctx?: CanvasRenderingContext2D,
): CategoryLabelLayout {
  const labels = cats.map((raw) => formatChartCategory(raw, catFmt, date1904));
  if (labels.length === 0) {
    return { labels, mode: "horizontal", maxRotatedHeight: 14, maxRotatedLen: 40 };
  }
  const slotW = plotW / labels.length;
  const maxAllowed = Math.max(12, slotW - 4);
  const widths = labels.map((l) => estimateTextWidth(l, AXIS_LABEL_FONT_SIZE, ctx));
  const maxW = Math.max(0, ...widths);
  if (maxW <= maxAllowed) {
    return { labels, mode: "horizontal", maxRotatedHeight: 14, maxRotatedLen: maxW };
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
): void {
  ctx.textAlign = "center";
  for (let i = 0; i < labels.length; i++) {
    const cx = categoryPointX(plot, i, labels.length, midCategory);
    const pair = wrappedLines[i];
    if (pair) {
      ctx.fillText(pair[0], cx, plot.y + plot.h + 10);
      ctx.fillText(pair[1], cx, plot.y + plot.h + 20);
    } else {
      ctx.fillText(labels[i] ?? "", cx, plot.y + plot.h + 14);
    }
  }
}

function drawRotatedCategoryLabels(
  ctx: CanvasRenderingContext2D,
  plot: { x: number; y: number; w: number; h: number },
  labels: readonly string[],
  maxRotatedLen: number,
  midCategory: boolean,
): void {
  const step = plot.w / labels.length;
  const stride = step < 14 ? Math.ceil(14 / Math.max(1, step)) : 1;
  for (let i = 0; i < labels.length; i += stride) {
    const cx = categoryPointX(plot, i, labels.length, midCategory);
    const text = truncateWithEllipsis(labels[i] ?? "", maxRotatedLen, AXIS_LABEL_FONT_SIZE, ctx);
    ctx.save();
    ctx.translate(cx, plot.y + plot.h + 6);
    ctx.rotate(-ROTATE_RAD);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
}

/** Draws vertical-chart category labels using horizontal, wrapped, or rotated layout without overlap. */
export function drawVerticalCategoryLabels(
  ctx: CanvasRenderingContext2D,
  plot: { x: number; y: number; w: number; h: number },
  layout: CategoryLabelLayout,
  midCategory = false,
): void {
  const { labels, mode, wrappedLines, maxRotatedLen } = layout;
  if (labels.length === 0) return;
  const canRotate = typeof ctx.translate === "function" && typeof ctx.rotate === "function";
  ctx.fillStyle = "#475569";
  ctx.font = `400 ${AXIS_LABEL_FONT_SIZE}px system-ui, sans-serif`;

  if (mode === "wrapped" && wrappedLines) {
    drawWrappedCategoryLabels(ctx, plot, labels, wrappedLines, midCategory);
    return;
  }
  if (mode === "rotated" && canRotate) {
    drawRotatedCategoryLabels(ctx, plot, labels, maxRotatedLen, midCategory);
    return;
  }

  const step = plot.w / labels.length;
  ctx.textAlign = "center";
  const maxWidth = Math.max(10, step - 3);
  for (let i = 0; i < labels.length; i++) {
    const cx = categoryPointX(plot, i, labels.length, midCategory);
    const text = truncateWithEllipsis(labels[i] ?? "", maxWidth, AXIS_LABEL_FONT_SIZE, ctx);
    ctx.fillText(text, cx, plot.y + plot.h + 11);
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
