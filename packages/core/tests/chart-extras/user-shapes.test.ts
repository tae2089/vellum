import { describe, expect, it } from "vitest";
import { attachChartUserShapes } from "../../src/adapters/office-chart/extras/index.js";
import type { OoxmlChart } from "../../src/adapters/office-chart-parser.js";

const drawing =
  '<c:userShapes><cdr:relSizeAnchor><cdr:from><cdr:x>0.1</cdr:x><cdr:y>0.2</cdr:y></cdr:from><cdr:to><cdr:x>0.5</cdr:x><cdr:y>0.4</cdr:y></cdr:to><cdr:sp><cdr:spPr><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></cdr:spPr><cdr:txBody><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="1400" b="1"/><a:t>목표 &amp; 실적</a:t></a:r></a:p></cdr:txBody></cdr:sp></cdr:relSizeAnchor></c:userShapes>';

describe("chart user shapes #3393", () => {
  it("adds the anchored shape and drops the notice entry", () => {
    const chart = { type: "bar", series: [], omittedFeatures: ["user shapes"] } as OoxmlChart;
    const next = attachChartUserShapes(chart, drawing) as OoxmlChart & {
      extras: { handled: string[]; userShapes: unknown[] };
    };
    expect(next.omittedFeatures).toBeUndefined();
    expect(next.extras.handled).toEqual(["user shapes"]);
    expect(next.extras.userShapes).toEqual([
      expect.objectContaining({
        x: 0.1,
        y: 0.2,
        geometry: "rect",
        fill: "#ffff00",
        lines: [{ text: "목표 & 실적", size: 14, color: "#000000", bold: true, align: "ctr" }],
      }),
    ]);
  });

  it("leaves a chart without shapes alone", () => {
    const chart = { type: "bar", series: [] } as unknown as OoxmlChart;
    expect(attachChartUserShapes(chart, "<c:userShapes/>")).toBe(chart);
  });
});
