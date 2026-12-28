import { expect, test, vi } from "vitest";
import { resolveChartPointLabel } from "../../src/adapters/office-chart/data-labels.js";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

function render(settings: string) {
  const chart = parseOoxmlChartXml(
    `<c:chart><c:plotArea><c:barChart><c:ser><c:cat><c:v>North</c:v><c:v>South</c:v><c:v>West</c:v></c:cat><c:val><c:v>4</c:v><c:v>2</c:v><c:v>3</c:v></c:val>${settings}</c:ser></c:barChart><c:catAx><c:delete val="1"/></c:catAx><c:valAx><c:delete val="1"/></c:valAx></c:plotArea></c:chart>`,
  );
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
    measureText: () => ({ width: 32 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  return ctx.fillText.mock.calls;
}

test("#2515 a point-local rich text label does not turn labels on for the rest", () => {
  const labels = render(
    '<c:dLbls><c:dLbl><c:idx val="2"/><c:tx><c:rich><a:p><a:r><a:t>Reviewed</a:t></a:r></a:p></c:rich></c:tx><c:showVal val="1"/></c:dLbl></c:dLbls>',
  );
  expect(labels.map(([text]) => text)).toEqual(["Reviewed"]);
});

test("#2515 interpolates rich text fields and falls back for an unknown field", () => {
  const run = (text: string) => `<a:r><a:t>${text}</a:t></a:r>`;
  const field = (type: string) => `<a:fld type="${type}"><a:t>[${type}]</a:t></a:fld>`;
  const entry = (i: number, runs: string) =>
    `<c:dLbl><c:idx val="${i}"/><c:tx><c:rich><a:p>${runs}</a:p></c:rich></c:tx></c:dLbl>`;
  const first = entry(
    0,
    run("Area ") +
      field("CATEGORYNAME") +
      run(" / ") +
      field("SERIESNAME") +
      run(": ") +
      field("VALUE"),
  );
  const second = entry(1, field("UNRECOGNIZED"));
  expect(render(`<c:dLbls>${first}${second}</c:dLbls>`).map(([text]) => text)).toEqual([
    "Area North / Series 1: 4",
    "2",
  ]);
});

test("#2515 resolves percentage and cached cell rich fields when data is available", () => {
  const chart = parseOoxmlChartXml(
    `<c:pieChart><c:ser><c:val><c:v>2</c:v></c:val><c:dLbls><c:dLbl><c:idx val="0"/><c:tx><c:rich><a:p><a:fld type="CELLRANGE"><a:t>[CELLRANGE]</a:t></a:fld><a:r><a:t>: </a:t></a:r><a:fld type="PERCENTAGE"><a:t>[PERCENTAGE]</a:t></a:fld></a:p></c:rich></c:tx></c:dLbl></c:dLbls><c:extLst><c:ext><c15:datalabelsRange><c15:dlblRangeCache><c:pt idx="0"><c:v>Sales</c:v></c:pt></c15:dlblRangeCache></c15:datalabelsRange></c:ext></c:extLst></c:ser></c:pieChart>`,
  );
  const series = chart.series[0];
  if (!series) throw new Error("Missing series");
  expect(resolveChartPointLabel(series, 0, 2, { seriesIndex: 0, percentage: 0.25 })?.text).toBe(
    "Sales: 25%",
  );
});

test("#2515 category labels can be placed at the inside base", () => {
  const labels = render('<c:dLbls><c:showCatName val="1"/><c:dLblPos val="inBase"/></c:dLbls>');
  expect(labels.map(([text]) => text)).toEqual(["North", "South", "West"]);
  for (const [, , y] of labels) expect(y).toBeGreaterThan(260);
});
