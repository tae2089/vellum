import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2715 reserves measured title clearance for the widest formatted value tick", () => {
  const chart =
    parseOoxmlChartXml(`<c:chart><c:plotArea><c:barChart><c:ser><c:val><c:v>3000</c:v></c:val></c:ser></c:barChart>
    <c:valAx><c:numFmt formatCode='#,##0&quot; WON&quot;'/><c:title><a:t>Revenue</a:t></c:title></c:valAx></c:plotArea></c:chart>`);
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
    translate: vi.fn(),
    rotate: vi.fn(),
    measureText: (s: string) => ({ width: 8 * s.length }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const revenueX = ctx.translate.mock.calls[0]?.[0];
  const tick = ctx.fillText.mock.calls.find(([s]) => /3,000/.test(s));
  if (!tick || revenueX === undefined) throw new Error("Missing title or tick");
  expect(tick[1] - ctx.measureText(tick[0]).width).toBeGreaterThan(revenueX + 7);
});
