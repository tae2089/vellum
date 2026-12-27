import { expect, it, vi } from "vitest";
import { drawPresetShapePath } from "../../src/adapters/pptx/pptx-geometry.js";

function pathFor(shapeType: string) {
  const ctx = {
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
  };
  drawPresetShapePath(ctx as unknown as CanvasRenderingContext2D, {
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    paragraphs: [],
    shapeType,
  });
  return ctx;
}

it("#2741 pentagon has a top apex and a horizontal bottom edge", () => {
  const { moveTo, lineTo, closePath } = pathFor("pentagon");
  expect(moveTo).toHaveBeenCalledWith(50, 0);
  expect(lineTo.mock.calls.map(([x, y]) => [Math.round(x), Math.round(y)])).toEqual([
    [100, 38],
    [81, 100],
    [19, 100],
    [0, 38],
  ]);
  expect(closePath).toHaveBeenCalledOnce();
  expect(pathFor("homePlate").lineTo).toHaveBeenCalledWith(100, 50);
});
