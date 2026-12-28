import { expect, test } from "vitest";
import { computePieGeometry } from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test.each([
  [90, 0],
  [180, Math.PI / 2],
  [360, -Math.PI / 2],
])("#2550 starts the first slice at %s clockwise from noon", (angle, expected) => {
  const chart = parseOoxmlChartXml(
    `<c:pieChart><c:ser><c:val><c:v>1</c:v><c:v>3</c:v></c:val></c:ser><c:firstSliceAng val="${angle}"/></c:pieChart>`,
  );
  const first = computePieGeometry(chart, { x: 0, y: 0, w: 400, h: 300 })?.slices[0];
  expect(first?.startAngle).toBeCloseTo(expected);
  expect(first?.sliceAngle).toBeCloseTo(Math.PI / 2);
});
