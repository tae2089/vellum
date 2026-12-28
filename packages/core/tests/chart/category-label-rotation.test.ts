import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test.each([-5400000, 2700000, 0])("#2908 honors explicit DrawingML category rotation %i", (rot) => {
  const chart = parseOoxmlChartXml(
    `<c:chart><c:plotArea><c:barChart><c:ser><c:cat><c:v>Seoul</c:v><c:v>Busan</c:v></c:cat><c:val><c:v>5</c:v><c:v>2</c:v></c:val></c:ser></c:barChart><c:catAx><c:txPr><a:bodyPr rot="${rot}" vert="horz"/></c:txPr></c:catAx></c:plotArea></c:chart>`,
  );
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 20 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const rotations = ctx.rotate.mock.calls.map(([angle]) => angle);
  expect(rotations).toEqual(rot ? Array(2).fill((rot * Math.PI) / 10800000) : []);
});
