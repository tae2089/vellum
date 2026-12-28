import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test.each(["line", "bar"])(
  "#2460 uses a log value scale and reverses vertical category slots in %s",
  (type) => {
    const tag = `${type}Chart`;
    const chart = parseOoxmlChartXml(`<c:chart><c:plotArea><c:${tag}><c:ser>
    <c:cat><c:v>A</c:v><c:v>B</c:v><c:v>C</c:v></c:cat><c:val><c:v>1</c:v><c:v>10</c:v><c:v>100</c:v></c:val>
    </c:ser></c:${tag}><c:catAx><c:scaling><c:orientation val="maxMin"/></c:scaling></c:catAx>
    <c:valAx><c:scaling><c:min val="1"/><c:max val="100"/><c:logBase val="10"/></c:scaling></c:valAx></c:plotArea></c:chart>`);
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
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
    const slots = ctx.fillText.mock.calls
      .filter(([text]) => /^[ABC]$/.test(text))
      .map(([, x]) => x);
    expect(slots).toEqual([411, 261, 111]);
    expect(ctx.fillText.mock.calls.some(([s]) => s === "10")).toBe(true);
    if (type === "line") expect(ctx.arc.mock.calls.map(([, y]) => y)).toEqual([276, 144, 12]);
    else expect(ctx.fillRect.mock.calls.slice(1).map(([, y]) => y)).toEqual([276, 144, 12]);
  },
);
