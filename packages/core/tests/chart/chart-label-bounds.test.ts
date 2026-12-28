import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2528 reserves room for large untitled ticks and keeps rotated labels clear of the legend", () => {
  const chart = parseOoxmlChartXml(
    `<c:chart><c:plotArea><c:barChart><c:ser><c:cat><c:v>Exceptionally long category name one</c:v><c:v>Exceptionally long category name two</c:v></c:cat><c:val><c:v>2000000000</c:v><c:v>700000000</c:v></c:val></c:ser></c:barChart><c:valAx><c:numFmt formatCode="#,##0"/></c:valAx></c:plotArea><c:legend/></c:chart>`,
  );
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    fillText: vi.fn(),
    measureText: (s: string) => ({ width: 6 * s.length }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 205,
    height: 145,
  });
  const tick = ctx.fillText.mock.calls.find(([s, x]) => /,/.test(s) && x > 0);
  if (!tick) throw new Error("Missing large formatted tick");
  expect(tick[1] - ctx.measureText(tick[0]).width).toBeGreaterThan(0);
  const labels = ctx.fillText.mock.calls.filter(([, x, y]) => x === 0 && y === 0);
  expect(labels.length).toBe(2);
  labels.forEach(([s], i) => {
    const [x = 0, y = 0] = ctx.translate.mock.calls[i] ?? [];
    const angle = ctx.rotate.mock.calls[i]?.[0] ?? 0;
    const length = ctx.measureText(s).width;
    expect(x - length * Math.cos(angle)).toBeGreaterThan(1);
    expect(y + length * Math.abs(Math.sin(angle))).toBeLessThan(125);
  });
});
