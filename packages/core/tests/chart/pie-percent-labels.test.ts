import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2459 uses the actual slice ratio for percentage labels", () => {
  const chart = parseOoxmlChartXml(
    '<c:chart><c:plotArea><c:pieChart><c:ser><c:val><c:v>2</c:v><c:v>6</c:v></c:val></c:ser><c:dLbls><c:showPercent val="1"/><c:numFmt formatCode="0.0%" sourceLinked="0"/></c:dLbls></c:pieChart></c:plotArea></c:chart>',
  );
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    fillText: vi.fn(),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  expect(ctx.fillText.mock.calls.map(([text]) => text)).toEqual(["25.0%", "75.0%"]);
});
