import type { ValueRange } from "../office-chart-axes.js";
import { estimateTextWidth } from "../office-chart-format.js";
import type { ChartCartesianPlan } from "../office-chart-geometry.js";
import { AXIS_LABEL_FONT_SIZE } from "../office-chart-labels.js";
import type { OoxmlChart, OoxmlChartAxis } from "../office-chart-parser.js";
import { formatValueAxisTick, valueAxisTicks } from "./value-axis-ticks.js";

function axisTicksWidth(
  ctx: CanvasRenderingContext2D,
  axis: OoxmlChartAxis | undefined,
  range: ValueRange,
  percent: boolean,
  fmt: string | undefined,
  date1904?: boolean,
): number {
  if (axis?.deleted || axis?.tickLblPos === "none") return 0;
  const { values: ticks, step } = valueAxisTicks(range);
  return (
    (axis?.title ? 24 : 8) +
    Math.max(
      ...ticks.map((v) =>
        estimateTextWidth(
          formatValueAxisTick(v, step, axis, percent, fmt, date1904),
          AXIS_LABEL_FONT_SIZE,
          ctx,
        ),
      ),
    )
  );
}

export function reserveAxisTickPadding(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  plan: ChartCartesianPlan,
  side: { padLeft: number; padRight: number },
  width: number,
): { padLeft: number; padRight: number } {
  if (plan.horizontal && !plan.verticalOverlay) return side;
  ctx.save();
  ctx.font = `400 ${AXIS_LABEL_FONT_SIZE}px system-ui, sans-serif`;
  const main = plan.horizontal
    ? 0
    : axisTicksWidth(
        ctx,
        chart.valAxis,
        plan.primaryRange,
        plan.percentStacked,
        plan.valFmt,
        chart.date1904,
      );
  const secondaryRange = plan.verticalOverlay?.range ?? plan.secondaryRange;
  const secondary = secondaryRange
    ? axisTicksWidth(
        ctx,
        chart.secondaryValAxis,
        secondaryRange,
        false,
        plan.verticalOverlay?.format ?? plan.secValFmt,
        chart.date1904,
      )
    : 0;
  ctx.restore();
  const atRight = chart.valAxis?.crosses === "max" && !plan.hasSecondary;
  const limit = width * 0.42;
  return {
    padLeft: Math.max(side.padLeft, Math.min(limit, atRight ? 0 : main)),
    padRight: Math.max(side.padRight, Math.min(limit, atRight ? main : secondary)),
  };
}
