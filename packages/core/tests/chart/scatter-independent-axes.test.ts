import { expect, test } from "vitest";
import { resolveChartCartesianPlan } from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const plot = (x: number, y: number, mark: number) =>
  `<c:scatterChart><c:ser><c:xVal><c:v>${mark}</c:v></c:xVal><c:yVal><c:v>${mark}</c:v></c:yVal></c:ser><c:axId val="${x}"/><c:axId val="${y}"/></c:scatterChart>`;
const axis = (id: number, pos: string, max: number) =>
  `<c:valAx><c:axId val="${id}"/><c:axPos val="${pos}"/><c:scaling><c:min val="0"/><c:max val="${max}"/></c:scaling></c:valAx>`;

test("#3742 resolves each scatter plot's X and Y axes independently", () => {
  const chart = parseOoxmlChartXml(
    `<c:plotArea>${plot(3, 5, 5)}${plot(4, 6, 50)}${axis(3, "b", 10)}${axis(4, "t", 100)}${axis(5, "l", 20)}${axis(6, "r", 200)}</c:plotArea>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.primaryRange.maxVal).toBe(20);
  expect(plan.secondaryRange?.maxVal).toBe(200);
  expect(plan.scatterXGroups?.map(({ range }) => range.maxVal)).toEqual([10, 100]);
  expect(
    plan.scatterXGroups?.map(({ items }) => items.map(({ series }) => series.values[0])),
  ).toEqual([[5], [50]]);
});

test("#3742 items that reference the same X axis continue to share one scale", () => {
  const chart = parseOoxmlChartXml(
    `<c:plotArea>${plot(3, 5, 5)}${plot(3, 6, 8)}${axis(3, "b", 10)}${axis(5, "l", 20)}${axis(6, "r", 200)}</c:plotArea>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  expect(plan.scatterXRange?.maxVal).toBe(10);
  expect(plan.primaryScatters).toHaveLength(1);
  expect(plan.secondaryScatters).toHaveLength(1);
  expect(plan.scatterXGroups).toBeUndefined();
});
