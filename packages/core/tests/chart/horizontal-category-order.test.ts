import { expect, test, vi } from "vitest";
import { computeBarGroupGeometry } from "../../src/adapters/office-chart-bar-geometry.js";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test.each(["minMax", "maxMin"])(
  "#2915 places horizontal bars and labels in %s order",
  (orientation) => {
    const chart = parseOoxmlChartXml(`<c:chart><c:plotArea><c:barChart><c:barDir val="bar"/>
    <c:ser><c:cat><c:strLit><c:pt idx="0"><c:v>First</c:v></c:pt><c:pt idx="1"><c:v>Last</c:v></c:pt></c:strLit></c:cat>
    <c:val><c:numLit><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser>
    </c:barChart><c:catAx><c:scaling><c:orientation val="${orientation}"/></c:scaling></c:catAx></c:plotArea></c:chart>`);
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
    const labels = ctx.fillText.mock.calls.filter(([text]) => text === "First" || text === "Last");
    const [, firstBar, lastBar] = ctx.fillRect.mock.calls;
    const [firstLabel, lastLabel] = labels;
    if (!firstBar || !lastBar || !firstLabel || !lastLabel) throw new Error("Chart is incomplete");
    expect(firstBar[1] > lastBar[1]).toBe(orientation === "minMax");
    expect(firstLabel[2] > lastLabel[2]).toBe(orientation === "minMax");
  },
);

test.each([
  ["minMax", 0, 1],
  ["minMax", 50, 0.5],
  ["maxMin", 50, -0.5],
  ["minMax", 100, 0],
] as const)(
  "#2915 orders series within %s clusters with %i overlap",
  (categoryOrientation, barOverlap, offset) => {
    const bars = computeBarGroupGeometry(
      [5, 3].map((value, colorIndex) => ({
        colorIndex,
        series: { name: `Series ${colorIndex}`, values: [value], categories: ["One"], barOverlap },
      })),
      { minVal: 0, maxVal: 5 },
      { x: 10, y: 10, w: 100, h: 100 },
      true,
      false,
      false,
      { categoryOrientation },
    ).bars;
    const [first, second] = bars;
    if (!first || !second) throw new Error("Expected both series");
    expect(first.rawVal).toBe(5);
    expect(second.rawVal).toBe(3);
    expect(first.y - second.y).toBeCloseTo(first.h * offset);
  },
);
