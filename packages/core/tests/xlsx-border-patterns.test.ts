import { expect, test, vi } from "vitest";
import { drawXlsxCellBorders } from "../src/adapters/xlsx/xlsx-cell-draw.js";

test("compound XLSX patterns apply to vertical and diagonal borders without affecting the next stroke #2398", () => {
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    setLineDash: vi.fn(),
    transform: vi.fn(),
    stroke: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    lineWidth: 0,
  };
  drawXlsxCellBorders(
    ctx as unknown as CanvasRenderingContext2D,
    {
      top: { style: "dashdotdot" },
      right: { style: "slantdashdot" },
      bottom: { style: "thin" },
      left: { style: "hair" },
      diagonal: { style: "mediumdashdot" },
      diagonalUp: true,
    },
    10,
    10,
    80,
    90,
  );
  expect(ctx.stroke).toHaveBeenCalledTimes(5);
  expect(ctx.restore).toHaveBeenCalledTimes(5);
  expect(ctx.transform).toHaveBeenCalledWith(0, 1, -1, -0.65, 90, 10);
  expect(ctx.setLineDash.mock.calls.map(([pattern]) => pattern)).toEqual([
    [5, 2, 1, 2, 1, 2],
    [8, 3, 2, 3],
    [1, 1],
    [7, 3, 2, 3],
  ]);
  expect(ctx.lineWidth).toBeGreaterThan(1);
});
