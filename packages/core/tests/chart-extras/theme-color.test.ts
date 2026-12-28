import { describe, expect, it } from "vitest";
import {
  attachChartUserShapes,
  parseChartExtras,
  resolveChartExtrasTheme,
} from "../../src/adapters/office-chart/extras/index.js";
import type { OoxmlChart } from "../../src/adapters/office-chart-parser.js";

const scheme = (slot: string) => `<a:solidFill><a:schemeClr val="${slot}"/></a:solidFill>`;
const trend = `<c:ser><c:idx val="0"/><c:trendline><c:spPr><a:ln>${scheme("accent2")}</a:ln></c:spPr></c:trendline></c:ser>`;
const drawing = `<c:userShapes><cdr:relSizeAnchor><cdr:from><cdr:x>0</cdr:x><cdr:y>0</cdr:y></cdr:from><cdr:to><cdr:x>1</cdr:x><cdr:y>1</cdr:y></cdr:to><cdr:sp><cdr:spPr><a:prstGeom prst="rect"/>${scheme("accent2")}<a:ln>${scheme("accent6")}</a:ln></cdr:spPr></cdr:sp></cdr:relSizeAnchor></c:userShapes>`;
const theme = new Map([
  ["accent2", "#c0504d"],
  ["accent6", "#f79646"],
]);

describe("theme colors of chart accessories #3731 #3735", () => {
  const parsed = attachChartUserShapes(
    { type: "line", series: [], ...parseChartExtras("", trend) } as OoxmlChart,
    drawing,
  );

  it("takes the colors of the owning theme without changing the shared chart", () => {
    const themed = JSON.stringify(resolveChartExtrasTheme(parsed, theme));
    expect(themed.match(/#c0504d/g)).toHaveLength(2);
    expect(themed).toContain("#f79646");
    expect(JSON.stringify(parsed)).not.toContain("#c0504d");
  });

  it("leaves a chart without accessories as it is", () => {
    const plain = { type: "bar", series: [] } as unknown as OoxmlChart;
    expect(resolveChartExtrasTheme(plain, theme)).toBe(plain);
  });
});
