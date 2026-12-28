import { expect, test, vi } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

test.each([
  ["lineChart", "dropLines"],
  ["barChart", "serLines"],
])("#2572 %s renders %s", (plot, tag) => {
  const values = "<c:ser><c:val><c:v>2</c:v><c:v>4</c:v></c:val></c:ser>";
  const chart = parseOoxmlChartXml(
    `<c:${plot}>${plot === "barChart" ? '<c:grouping val="stacked"/>' : ""}${values}<c:${tag}><c:spPr><a:ln><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill></a:ln></c:spPr></c:${tag}></c:${plot}>`,
  );
  const colors: string[] = [];
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    stroke() {
      colors.push(this.strokeStyle);
    },
    strokeStyle: "",
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 10 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 400,
    height: 300,
  });
  expect(colors).toContain("#22aa66");
});
