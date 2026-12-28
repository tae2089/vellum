import { expect, it, vi } from "vitest";
import { withPptxStrokeGeometry } from "../../src/adapters/pptx/pptx-geometry.js";
import { parseShapeFillStroke } from "../../src/adapters/pptx/pptx-style-refs.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2615 applies round joins and clips a doubled inward outline", () => {
  const style = parseShapeFillStroke(
    '<p:spPr><a:ln algn="in"><a:round/></a:ln></p:spPr>',
    parseThemeColors(""),
  );
  expect(style.strokeGeometry).toMatchObject({ join: "round", inward: true });
  const ctx = { save: vi.fn(), restore: vi.fn(), clip: vi.fn(), lineJoin: "miter" };
  const draw = vi.fn();
  withPptxStrokeGeometry(
    ctx as unknown as CanvasRenderingContext2D,
    { ...style, x: 0, y: 0, width: 80, height: 80, paragraphs: [] },
    draw,
  );
  expect(ctx.lineJoin).toBe("round");
  expect(ctx.clip).toHaveBeenCalledOnce();
  expect(draw).toHaveBeenCalledWith(2);
  expect(ctx.restore).toHaveBeenCalledOnce();
});
