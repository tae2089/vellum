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
        fill: { color: "#ffff00" },
        lines: [
          { text: "목표 & 실적", size: 14, color: { color: "#000000" }, bold: true, align: "ctr" },
        ],
      }),
    ]);
  });

  it("leaves a chart without shapes alone", () => {
    const chart = { type: "bar", series: [] } as unknown as OoxmlChart;
    expect(attachChartUserShapes(chart, "<c:userShapes/>")).toBe(chart);
  });
});

describe("grouped chart user shapes #3393", () => {
  const at = (tag: string, x: number, y: number) =>
    `<cdr:${tag}><cdr:x>${x}</cdr:x><cdr:y>${y}</cdr:y></cdr:${tag}>`;
  const xfrm = (x: number, y: number, cx: number, cy: number, child = "") =>
    `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/>${child}</a:xfrm>`;
  const sp = (x: number) =>
    `<cdr:sp><cdr:spPr>${xfrm(x, 100, 50, 100)}<a:prstGeom prst="rect"/></cdr:spPr></cdr:sp>`;
  const group = (members: string) =>
    `<c:userShapes><cdr:relSizeAnchor>${at("from", 0.2, 0.2)}${at("to", 0.6, 0.4)}<cdr:grpSp><cdr:grpSpPr>${xfrm(0, 0, 200, 100, '<a:chOff x="100" y="100"/><a:chExt cx="200" cy="100"/>')}</cdr:grpSpPr>${members}</cdr:grpSp></cdr:relSizeAnchor></c:userShapes>`;
  const attach = (drawing: string) => {
    const chart = { type: "bar", series: [], omittedFeatures: ["user shapes"] } as OoxmlChart;
    return attachChartUserShapes(chart, drawing) as OoxmlChart & {
      extras?: { userShapes: Array<{ x: number; width: number }> };
    };
  };

  it("places each member inside the group's box", () => {
    const next = attach(group(sp(100) + sp(250)));
    const boxes = next.extras?.userShapes.map((s) => [+s.x.toFixed(3), +s.width.toFixed(3)]);
    expect(boxes).toEqual([
      [0.2, 0.1],
      [0.5, 0.1],
    ]);
    expect(next.omittedFeatures).toBeUndefined();
  });

  it("keeps the notice when a picture is left out", () => {
    const next = attach(group(`${sp(100)}<cdr:pic/><cdr:pic></cdr:pic>`));
    expect(next.extras?.userShapes).toHaveLength(1);
    expect(next.omittedFeatures).toEqual(["user shapes"]);
  });
});
