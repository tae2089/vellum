import { expect, it, vi } from "vitest";
import { resolveLinearGradientFill } from "../../src/adapters/pptx/pptx-geometry.js";
import { parseGradientFill, parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2657 offsets only the shape rotation for a fixed gradient axis", () => {
  const grad = parseGradientFill(
    '<a:gradFill rotWithShape="0"><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>',
    parseThemeColors(""),
  );
  expect(grad?.rotWithShape).toBe(false);
  if (!grad) throw new Error("Gradient missing");
  const createLinearGradient = vi.fn(() => ({ addColorStop: vi.fn() }));
  const ctx = { createLinearGradient } as unknown as CanvasRenderingContext2D;
  resolveLinearGradientFill(ctx, grad, 0, 0, 100, 100, { rot: 90 });
  expect(createLinearGradient.mock.calls[0]?.map(Math.round)).toEqual([50, 100, 50, 0]);
});
