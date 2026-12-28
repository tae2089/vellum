import { expect, it, vi } from "vitest";
import { applyLineDash } from "../../src/adapters/pptx/pptx-geometry.js";
import {
  parsePptxConnector,
  parseShapeFillStroke,
} from "../../src/adapters/pptx/pptx-style-refs.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2664 keeps the two dots in the lgDashDotDot preset", () => {
  const setLineDash = vi.fn();
  applyLineDash({ setLineDash } as unknown as CanvasRenderingContext2D, "lgDashDotDot", 2);
  expect(setLineDash).toHaveBeenCalledWith([18, 6, 3, 6, 3, 6]);
});

it("#2664 custom dash pairs scale exactly by stroke width for connectors and shapes", () => {
  const xml =
    '<p:spPr><a:ln><a:custDash><a:ds d="300000" sp="100000"/><a:ds d="50%" sp="200%"/></a:custDash></a:ln></p:spPr>';
  const theme = parseThemeColors("");
  const connector = parsePptxConnector(xml, { x: 0, y: 0, width: 120, height: 0 }, theme);
  const shape = parseShapeFillStroke(xml, theme);
  const setLineDash = vi.fn();
  const ctx = { setLineDash } as unknown as CanvasRenderingContext2D;
  applyLineDash(ctx, connector.dashStyle, 2);
  applyLineDash(ctx, shape.dashStyle, 0.5);
  expect(setLineDash.mock.calls).toEqual([[[6, 2, 1, 4]], [[1.5, 0.5, 0.25, 1]]]);
});
