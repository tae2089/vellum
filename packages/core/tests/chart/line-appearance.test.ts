import { expect, test, vi } from "vitest";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { strokeSeriesLine } from "../../src/adapters/office-chart-series-render.js";

test("#2520 line style sets smoothing, width, dash and marker visibility", () => {
  const chart = parseOoxmlChartXml(
    '<c:lineChart><c:ser><c:spPr><a:ln w="50800"><a:prstDash val="sysDash"/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker><c:smooth val="1"/><c:val><c:v>1</c:v><c:v>3</c:v><c:v>2</c:v></c:val></c:ser></c:lineChart>',
  );
  const plan = resolveChartCartesianPlan(chart);
  const line = plan.primaryLines[0];
  if (!line) throw new Error("Missing line");
  const ctx = {
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    lineWidth: 0,
  };
  strokeSeriesLine(
    ctx as unknown as CanvasRenderingContext2D,
    line,
    plan.primaryRange,
    { x: 0, y: 0, w: 400, h: 300 },
    3,
    true,
  );
  expect(ctx.lineWidth).toBe(4);
  expect(ctx.setLineDash).toHaveBeenCalledWith([12, 4]);
  expect(ctx.bezierCurveTo).toHaveBeenCalledTimes(2);
  expect(ctx.arc).not.toHaveBeenCalled();
});
