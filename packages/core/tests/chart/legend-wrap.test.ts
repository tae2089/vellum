import { expect, test, vi } from "vitest";
import { drawChartLegend } from "../../src/adapters/office-chart-legend.js";

test("#2526 wraps every fitting legend item without reordering it", () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ label: `Unit ${i + 1}`, color: "#0044cc" }));
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    measureText: (s: string) => ({ width: s.length * 5 }),
    fillRect: vi.fn(),
    fillText: vi.fn(),
  };
  drawChartLegend(ctx as unknown as CanvasRenderingContext2D, items, 20, 200, 118);
  expect(ctx.fillText.mock.calls.map(([s]) => s)).toEqual(items.map(({ label }) => label));
  expect(new Set(ctx.fillRect.mock.calls.map(([, y]) => y)).size).toBe(4);
  expect(ctx.fillText.mock.calls.at(-1)?.[2]).toBe(200);
});
