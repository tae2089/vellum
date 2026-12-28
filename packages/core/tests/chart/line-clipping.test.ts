import { expect, test, vi } from "vitest";
import { strokeSeriesLine } from "../../src/adapters/office-chart-series-render.js";

function recordingContext() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
  };
}

const plot = { x: 20, y: 30, w: 200, h: 100 };

test("#2913 clips line segments without clipping visible point markers", () => {
  const ctx = recordingContext();
  strokeSeriesLine(
    ctx as unknown as CanvasRenderingContext2D,
    {
      colorIndex: 0,
      series: {
        name: "Trend",
        categories: ["a", "b", "c", "d"],
        values: [1, 3, 5, 2],
        showVal: true,
      },
    },
    { minVal: 2, maxVal: 4 },
    plot,
    4,
    true,
  );
  expect(ctx.rect).toHaveBeenCalledWith(plot.x, plot.y, plot.w, plot.h);
  expect(ctx.clip).toHaveBeenCalledTimes(1);
  expect(ctx.clip.mock.invocationCallOrder[0]).toBeLessThan(
    ctx.stroke.mock.invocationCallOrder[0] ?? 0,
  );
  expect(ctx.arc.mock.calls.map(([, y]) => y)).toEqual([80, 130]);
  expect(ctx.restore.mock.invocationCallOrder[0]).toBeLessThan(
    ctx.arc.mock.invocationCallOrder[0] ?? 0,
  );
  expect(ctx.moveTo.mock.calls[0]?.[1]).toBeGreaterThan(plot.y + plot.h);
  expect(ctx.lineTo.mock.calls[1]?.[1]).toBeLessThan(plot.y);
  expect(ctx.fillText.mock.calls.map(([value]) => value)).toEqual(["3", "2"]);
});

test("#2913 leaves automatically fitted lines and markers intact at both limits", () => {
  const ctx = recordingContext();
  strokeSeriesLine(
    ctx as unknown as CanvasRenderingContext2D,
    {
      colorIndex: 0,
      series: { name: "Trend", categories: ["a", "b"], values: [2, 4] },
    },
    { minVal: 2, maxVal: 4 },
    plot,
    2,
    true,
  );
  expect(ctx.clip).not.toHaveBeenCalled();
  expect(ctx.arc.mock.calls.map(([, y]) => y)).toEqual([130, 30]);
});
