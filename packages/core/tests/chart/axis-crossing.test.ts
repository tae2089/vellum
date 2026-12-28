import { expect, test, vi } from "vitest";
import { resolveCategoryCrossing } from "../../src/adapters/office-chart/axis-crossing.js";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2907 shares the explicit category crossing between the axis and column baselines", () => {
  const chart = parseOoxmlChartXml(`<c:chart><c:plotArea><c:barChart><c:ser>
    <c:cat><c:strLit><c:pt idx="0"><c:v>First</c:v></c:pt><c:pt idx="1"><c:v>Second</c:v></c:pt></c:strLit></c:cat>
    <c:val><c:numLit><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>1</c:v></c:pt></c:numLit></c:val>
    </c:ser></c:barChart><c:catAx><c:crossesAt val="2"/></c:catAx>
    <c:valAx><c:scaling><c:min val="0"/><c:max val="5"/></c:scaling><c:crosses val="max"/></c:valAx></c:plotArea></c:chart>`);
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
    measureText: () => ({ width: 20 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const [, above, below] = ctx.fillRect.mock.calls;
  if (!above || !below) throw new Error("Expected two columns");
  const crossingY = 12 + (300 - 12 - 24) * (3 / 5);
  expect(above[1] + above[3]).toBeCloseTo(crossingY);
  expect(below[1]).toBeCloseTo(crossingY);
  expect(above[1]).toBeLessThan(below[1]);
  const maxTick = ctx.fillText.mock.calls.find(([text]) => text === "5");
  expect(maxTick?.[1]).toBeGreaterThan(450);
  expect(ctx.moveTo.mock.calls.some(([x, y]) => x > 450 && y === 12)).toBe(true);
  expect(ctx.lineTo.mock.calls.some(([, y]) => Math.abs(y - crossingY) < 0.01)).toBe(true);
});

test("#2907 aligns explicit category crossings with the configured scale", () => {
  function crossing(tag: string) {
    const chart = parseOoxmlChartXml(
      `<c:plotArea><c:lineChart/><c:valAx>${tag}</c:valAx></c:plotArea>`,
    );
    return resolveCategoryCrossing(4, chart.valAxis);
  }
  expect(crossing('<c:crossesAt val="1"/>')).toBe(crossing('<c:crosses val="autoZero"/>'));
  expect(crossing('<c:crossesAt val="3"/><c:crossBetween val="between"/>')).toBe(0.5);
  expect(crossing('<c:crossesAt val="3"/><c:crossBetween val="midCat"/>')).toBeCloseTo(2 / 3);
});
