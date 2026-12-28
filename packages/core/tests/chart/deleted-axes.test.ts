import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test.each(["col", "bar"])("#2530 suppresses deleted %s axes but keeps data", (direction) => {
  const xml = `<c:chart><c:plotArea><c:barChart><c:barDir val="${direction}"/><c:ser>
    <c:cat><c:v>Alpha</c:v></c:cat><c:val><c:v>5</c:v></c:val></c:ser></c:barChart>
    <c:valAx><c:delete val="1"/><c:title><a:t>Value</a:t></c:title></c:valAx>
    <c:catAx><c:delete val="true"/></c:catAx></c:plotArea></c:chart>`;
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
    measureText: () => ({ width: 20 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, parseOoxmlChartXml(xml), {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  expect(ctx.lineTo).not.toHaveBeenCalled();
  expect(ctx.fillText).not.toHaveBeenCalled();
  expect(ctx.fillRect).toHaveBeenCalledTimes(2);
});
