import { expect, test } from "vitest";
import { computeChartPlotRect } from "../../src/adapters/office-chart-geometry.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

const bounds = { x: 40, y: 40, width: 500, height: 300 };
const rect = (target: string) =>
  computeChartPlotRect(
    parseOoxmlChartXml(
      `<c:plotArea><c:layout><c:manualLayout>${target}<c:x val="0.2"/><c:y val="0.2"/><c:w val="0.5"/><c:h val="0.5"/></c:manualLayout></c:layout><c:barChart/></c:plotArea>`,
    ),
    bounds,
    false,
    false,
  );

test("#3394 outer layout insets plot coordinates for axis labels", () => {
  const outer = rect('<c:layoutTarget val="outer"/>');
  expect(outer.x).toBeGreaterThan(140);
  expect(outer.y).toBeGreaterThan(100);
  expect(outer.y + outer.h).toBeLessThan(250);
  expect(outer.x + outer.w).toBeLessThan(390);
});

test("#3394 explicit inner and the legacy unspecified target preserve the data rectangle", () => {
  expect(rect('<c:layoutTarget val="inner"/>')).toEqual({ x: 140, y: 100, w: 250, h: 150 });
  expect(rect("")).toEqual(rect('<c:layoutTarget val="inner"/>'));
});
