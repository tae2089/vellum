import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2717 moves an out-of-plot negative value inside its bar", () => {
  const chart = parseOoxmlChartXml(`<c:chart><c:plotArea><c:barChart><c:barDir val="bar"/>
    <c:dLbls><c:showVal val="1"/><c:dLblPos val="outEnd"/></c:dLbls><c:ser>
    <c:cat><c:v>Alpha</c:v><c:v>Delta</c:v></c:cat><c:val><c:v>4</c:v><c:v>-5</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart>`);
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn(),
    measureText: (s: string) => ({ width: 5 * s.length }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const value = ctx.fillText.mock.calls.find(([text, , y]) => text === "-5" && y < 200);
  const delta = ctx.fillText.mock.calls.find(([text]) => text === "Delta");
  expect(delta?.[1]).toBeLessThan(52);
  expect(value?.[1]).toBeGreaterThan(52);
});
