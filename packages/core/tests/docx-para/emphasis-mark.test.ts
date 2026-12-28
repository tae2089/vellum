import { expect, test, vi } from "vitest";
import { drawRunTextAndMarks } from "../../src/adapters/docx/docx-run-draw.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

function paintMark(emphasisMark: string) {
  const arc = vi.fn();
  const bezierCurveTo = vi.fn();
  const fill = vi.fn();
  const ctx = {
    arc,
    bezierCurveTo,
    fill,
    fillText: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    closePath: vi.fn(),
    measureText: () => ({ width: 24 }),
  } as unknown as CanvasRenderingContext2D;
  drawRunTextAndMarks(
    ctx,
    {
      text: "X",
      x: 0,
      width: 24,
      style: { ...DEFAULT_RUN_STYLE, fontSize: 32, emphasisMark },
    },
    10,
    50,
    32,
    false,
  );
  return { arc, bezierCurveTo, fill };
}

test("#2819 draws a comma contour rather than the circle used for a dot", () => {
  const comma = paintMark("comma");
  expect(comma.arc).not.toHaveBeenCalled();
  expect(comma.bezierCurveTo).toHaveBeenCalled();
  expect(comma.fill).toHaveBeenCalledOnce();
  const dot = paintMark("dot");
  expect(dot.arc).toHaveBeenCalledOnce();
  expect(dot.bezierCurveTo).not.toHaveBeenCalled();
});
