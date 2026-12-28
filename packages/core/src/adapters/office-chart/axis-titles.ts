import type { AxisDrawOptions, PlotRect } from "../office-chart-axes.js";
import { drawAxisTitleText } from "../office-chart-labels.js";

export function drawVerticalAxisTitles(
  ctx: CanvasRenderingContext2D,
  plot: PlotRect,
  options: AxisDrawOptions | undefined,
): void {
  const b = options?.bounds;
  if (!options || !b) return;
  if (options.valTitle && !options.valueAxis?.deleted) {
    const atRight = options.valueAxis?.crosses === "max" && !options.secValTitle;
    drawAxisTitleText(
      ctx,
      options.valTitle,
      atRight ? b.x + b.width - 10 : b.x + 10,
      plot.y + plot.h / 2,
      atRight ? Math.PI / 2 : -Math.PI / 2,
    );
  }
  if (options.secValTitle && !options.secondaryValueAxis?.deleted) {
    drawAxisTitleText(
      ctx,
      options.secValTitle,
      b.x + b.width - 10,
      plot.y + plot.h / 2,
      Math.PI / 2,
    );
  }
  if (options.catTitle && !options.categoryAxis?.deleted) {
    const titleY = b.y + b.height - (options.hasLegend ? 23 : 8) - (options.legendExtraBottom ?? 0);
    drawAxisTitleText(ctx, options.catTitle, plot.x + plot.w / 2, titleY, 0);
  }
}
