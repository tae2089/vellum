import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test.each(["col", "bar"])("#2573 skips every other category text in %s, not its bar", (dir) => {
  const chart = parseOoxmlChartXml(`<c:chart><c:plotArea><c:barChart><c:barDir val="${dir}"/><c:ser>
    <c:cat><c:v>Alpha</c:v><c:v>Bravo</c:v><c:v>Charlie</c:v><c:v>Delta</c:v></c:cat>
    <c:val><c:v>1</c:v><c:v>2</c:v><c:v>3</c:v><c:v>4</c:v></c:val></c:ser></c:barChart>
    <c:catAx><c:tickLblSkip val="2"/></c:catAx></c:plotArea></c:chart>`);
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 20 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  expect(
    ctx.fillText.mock.calls.map(([text]) => text).filter((text) => /^[A-D]/.test(text)),
  ).toEqual(["Alpha", "Charlie"]);
  expect(ctx.fillRect).toHaveBeenCalledTimes(5);
});
