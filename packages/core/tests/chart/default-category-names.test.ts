import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2705 numbers uncached category slots for all plotted values", () => {
  const chart = parseOoxmlChartXml(
    '<c:chart><c:plotArea><c:barChart><c:ser><c:val><c:v>4</c:v><c:v>3</c:v><c:v>5</c:v></c:val></c:ser></c:barChart><c:valAx><c:delete val="1"/></c:valAx></c:plotArea></c:chart>',
  );
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 10 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  expect(ctx.fillText.mock.calls.map(([label]) => label)).toEqual(["1", "2", "3"]);
});
