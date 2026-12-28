import { expect, test, vi } from "vitest";
import {
  drawVerticalValueTicks,
  valueAxisTicks,
} from "../../src/adapters/office-chart/value-axis-ticks.js";
import { computeChartPlotRect } from "../../src/adapters/office-chart-geometry.js";

test("#2942 short charts leave space for plot and labels without overlapping tick text", () => {
  const bounds = { x: 40, y: 40, width: 120, height: 60 };
  const plot = computeChartPlotRect(
    { type: "bar", title: "Short", series: [] },
    bounds,
    true,
    false,
    undefined,
    { padLeft: 32, padRight: 12, legendExtraBottom: 12 },
  );
  expect(plot.y + plot.h).toBeLessThanOrEqual(74);
  expect(plot.h).toBeGreaterThan(0);
  const fillText = vi.fn<(text: string, x: number, y: number) => void>();
  const ctx = { fillText, textAlign: "right" } as unknown as CanvasRenderingContext2D;
  const range = { minVal: 0, maxVal: 5 };
  drawVerticalValueTicks(ctx, plot, range, valueAxisTicks(range), 65, {
    percentStacked: false,
    bounds,
  });
  const ys = fillText.mock.calls.map(([, , y]) => y).sort((a, b) => a - b);
  expect(ys.length).toBeGreaterThan(0);
  for (let i = 1; i < ys.length; i++)
    expect((ys[i] ?? 0) - (ys[i - 1] ?? 0)).toBeGreaterThanOrEqual(9);
});
