import type { AxisDrawOptions, PlotRect } from "../office-chart-axes.js";
import { truncateWithEllipsis } from "../office-chart-format.js";
import type { CategoryLabelLayout } from "../office-chart-labels.js";
import { categoryPointX } from "./axis-crossing.js";

const LEVEL_HEIGHT = 11;

export function categoryGroupPadding(layout?: CategoryLabelLayout): number {
  return (layout?.categoryLevels?.length ?? 0) * LEVEL_HEIGHT;
}

function drawGroupRow(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  labels: readonly string[],
  count: number,
  baseline: number,
  options?: AxisDrawOptions,
): void {
  const starts = labels.flatMap((label, index) =>
    label && index < count ? [{ label, index }] : [],
  );
  const step = plot.w / Math.max(1, options?.midCategory ? count - 1 : count);
  for (const [index, start] of starts.entries()) {
    const end = (starts[index + 1]?.index ?? count) - 1;
    const x = categoryPointX(
      plot,
      (start.index + end) / 2,
      count,
      options?.midCategory,
      options?.categoryOrientation === "maxMin",
    );
    const width = Math.min(
      (end - start.index + 1) * step - 3,
      2 * Math.min(x - plot.x, plot.x + plot.w - x),
    );
    if (width >= 8) ctx.fillText(truncateWithEllipsis(start.label, width, 9, ctx), x, baseline);
  }
}

export function drawGroupedCategoryLabels(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  layout: CategoryLabelLayout,
  options?: AxisDrawOptions,
): void {
  if (!layout.categoryLevels?.length || !layout.labels.length) return;
  const bounds = options?.bounds;
  const bottom = bounds
    ? bounds.y +
      bounds.height -
      (options.hasLegend ? 20 : 3) -
      (options.catTitle ? 14 : 0) -
      (options.legendExtraBottom ?? 0)
    : Infinity;
  const first = plot.y + plot.h + Math.max(22, layout.maxRotatedHeight + 8);
  ctx.textAlign = "center";
  for (const [index, labels] of layout.categoryLevels.entries()) {
    const baseline = first + index * LEVEL_HEIGHT;
    if (baseline > bottom) break;
    drawGroupRow(ctx, plot, labels, layout.labels.length, baseline, options);
  }
}
