import { expect, it, vi } from "vitest";
import { drawConnectorPath } from "../../src/adapters/pptx/pptx-connector.js";
import { parsePptxConnector } from "../../src/adapters/pptx/pptx-style-refs.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2482 keeps open and oval marker geometry with independent length and width scales", () => {
  const xml =
    '<p:spPr><a:ln w="50800"><a:headEnd type="oval" w="sm" len="lg"/><a:tailEnd type="arrow" w="lg" len="sm"/></a:ln></p:spPr>';
  const line = parsePptxConnector(xml, { x: 0, y: 0, width: 100, height: 0 }, parseThemeColors(""));
  expect(line).toMatchObject({
    headEnd: "oval",
    headEndSize: { width: "sm", length: "lg" },
    tailEnd: "arrow",
    tailEndSize: { width: "lg", length: "sm" },
  });
  const noOp = vi.fn();
  const mock = {
    save: noOp,
    restore: noOp,
    translate: noOp,
    rotate: noOp,
    beginPath: noOp,
    moveTo: noOp,
    lineTo: noOp,
    fill: vi.fn(),
    stroke: vi.fn(),
    closePath: vi.fn(),
    ellipse: vi.fn(),
    setLineDash: noOp,
  };
  drawConnectorPath(mock as unknown as CanvasRenderingContext2D, line);
  const [cx, cy, rx, ry] = mock.ellipse.mock.calls[0] ?? [];
  expect(cx).toBeLessThan(0);
  expect(cy).toBe(0);
  expect(rx).toBeGreaterThan(ry);
  expect(mock.fill).toHaveBeenCalledOnce();
  expect(mock.stroke).toHaveBeenCalledTimes(2);
  expect(mock.closePath).not.toHaveBeenCalled();
});
