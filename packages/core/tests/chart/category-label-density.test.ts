import { expect, test, vi } from "vitest";
import {
  drawVerticalCategoryLabels,
  planCategoryLabelLayout,
} from "../../src/adapters/office-chart-labels.js";

test("#2919 dense short labels fit at uniformly skipped original slot positions", () => {
  const labels = Array.from({ length: 60 }, (_, i) => String(i));
  const mock = { fillText: vi.fn(), measureText: (s: string) => ({ width: 5 * s.length }) };
  const ctx = mock as unknown as CanvasRenderingContext2D;
  const plot = { x: 0, y: 0, w: 180, h: 90 };
  const layout = planCategoryLabelLayout(labels, plot.w, undefined, false, ctx);
  drawVerticalCategoryLabels(ctx, plot, layout);
  const draws = mock.fillText.mock.calls;
  expect(draws.map(([label]) => label)).toEqual(labels.filter((_, i) => i % 5 === 0));
  expect(draws[1]?.[1] - draws[0]?.[1]).toBeCloseTo(15);
});
