import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

function renderWithLabelPosition(position: string) {
  const chart = parseOoxmlChartXml(`<c:plotArea><c:barChart><c:ser>
    <c:cat><c:strLit><c:pt idx="0"><c:v>Alpha</c:v></c:pt></c:strLit></c:cat>
    <c:val><c:numLit><c:pt idx="0"><c:v>5</c:v></c:pt></c:numLit></c:val>
    </c:ser></c:barChart><c:catAx><c:tickLblPos val="${position}"/></c:catAx></c:plotArea>`);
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
  return { chart, ctx };
}

test("#2911 keeps the axis line when its tick labels are hidden", () => {
  const visible = renderWithLabelPosition("nextTo");
  const hidden = renderWithLabelPosition("none");
  expect(visible.ctx.fillText.mock.calls.map(([text]) => text)).toContain("Alpha");
  expect(hidden.ctx.fillText.mock.calls.map(([text]) => text)).not.toContain("Alpha");
  expect(hidden.ctx.lineTo.mock.calls).toEqual(visible.ctx.lineTo.mock.calls);
  expect(hidden.chart.catAxis).toMatchObject({ tickLblPos: "none" });
});
