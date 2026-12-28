import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test.each(["between", "midCat"])("#2581 aligns points and labels with %s", (mode) => {
  const chart = parseOoxmlChartXml(`<c:chart><c:plotArea><c:lineChart><c:ser>
    <c:cat><c:v>A</c:v><c:v>B</c:v><c:v>C</c:v></c:cat>
    <c:val><c:v>1</c:v><c:v>2</c:v><c:v>3</c:v></c:val>
    </c:ser></c:lineChart><c:valAx><c:crossBetween val="${mode}"/></c:valAx></c:plotArea></c:chart>`);
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 10 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const labels = ctx.fillText.mock.calls.filter(([text]) => /^[ABC]$/.test(text));
  const xs = ctx.arc.mock.calls.map(([x]) => x);
  expect(xs).toEqual(labels.map(([, x]) => x));
  if (mode === "midCat") expect(xs).toEqual([36, 261, 486]);
  else expect(xs).toEqual([111, 261, 411]);
});
