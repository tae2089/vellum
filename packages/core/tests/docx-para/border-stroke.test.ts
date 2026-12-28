import { expect, test, vi } from "vitest";
import { drawParagraphBoxes } from "../../src/adapters/docx/docx-paragraph-borders.js";
import { drawRunTextAndMarks } from "../../src/adapters/docx/docx-run-draw.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

function context() {
  const paint = {
    setLineDash: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
  };
  return { ctx: paint as unknown as CanvasRenderingContext2D, paint };
}

test("#2820 renders dashed paragraph edges and triple run borders", () => {
  const { ctx, paint } = context();
  const stroke = { sizePt: 1, color: "#c00000" };
  drawParagraphBoxes(ctx, [
    { x: 0, y: 0, width: 100, height: 20, borders: { top: { ...stroke, style: "dotdotdash" } } },
  ]);
  expect(paint.setLineDash).toHaveBeenCalledWith([4, 2, 1, 2, 1, 2]);
  paint.moveTo.mockClear();
  drawRunTextAndMarks(
    ctx,
    {
      text: "Word",
      x: 0,
      width: 60,
      style: { ...DEFAULT_RUN_STYLE, textBorder: { ...stroke, style: "triple" } },
    },
    12,
    30,
    12,
    false,
  );
  expect(paint.strokeRect).not.toHaveBeenCalled();
  expect(paint.moveTo).toHaveBeenCalledTimes(12);
});

test("#2820 wave has a changing ordinate and double wave adds another contour", () => {
  const { ctx, paint } = context();
  drawParagraphBoxes(ctx, [
    {
      x: 0,
      y: 5,
      width: 60,
      height: 20,
      borders: { top: { sizePt: 1, color: "#c00000", style: "doublewave" } },
    },
  ]);
  expect(paint.moveTo).toHaveBeenCalledTimes(2);
  expect(new Set(paint.lineTo.mock.calls.map((point) => point[1])).size).toBeGreaterThan(4);
});
