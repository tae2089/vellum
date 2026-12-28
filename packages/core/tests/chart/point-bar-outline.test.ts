import { expect, test } from "vitest";
import {
  computeBarGroupGeometry,
  resolveChartCartesianPlan,
} from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const fill = (color: string) => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const point = (id: number, paint: string) =>
  `<c:dPt><c:idx val="${id}"/><c:spPr>${paint}</c:spPr></c:dPt>`;
const outline = (color: string) => `<a:ln w="38100">${fill(color)}</a:ln>`;
function drawBars(points: string, seriesOutline = "") {
  const chart = parseOoxmlChartXml(
    `<c:plotArea><c:barChart><c:ser><c:spPr>${fill("0055AA")}${seriesOutline}</c:spPr>${points}<c:val><c:v>5</c:v><c:v>8</c:v><c:v>4</c:v></c:val></c:ser></c:barChart></c:plotArea>`,
  );
  const plan = resolveChartCartesianPlan(chart);
  return computeBarGroupGeometry(
    plan.primaryBars,
    plan.primaryRange,
    { x: 0, y: 0, w: 450, h: 300 },
    false,
    false,
    false,
  ).bars;
}

test("#3395 outlines a single point without changing its inherited fill", () => {
  const bars = drawBars(point(0, outline("FF2200")) + point(1, fill("33BB77")));
  expect(bars[0]).toMatchObject({ color: "#0055aa", strokeColor: "#ff2200", strokeWidth: 3 });
  expect(bars[1]).toMatchObject({ color: "#33bb77" });
  expect(bars[1]?.strokeColor).toBeUndefined();
  expect(bars[2]).toMatchObject({ color: "#0055aa" });
  expect(bars[2]?.strokeColor).toBeUndefined();
});

test("#3395 point noFill on the line suppresses only that point's inherited outline", () => {
  const bars = drawBars(point(1, "<a:ln><a:noFill/></a:ln>"), outline("FF2200"));
  expect(bars[0]?.strokeColor).toBe("#ff2200");
  expect(bars[1]?.strokeColor).toBeUndefined();
  expect(bars[2]?.strokeColor).toBe("#ff2200");
});
