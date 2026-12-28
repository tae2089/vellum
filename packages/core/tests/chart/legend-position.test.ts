import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test.each(["r", "l", "t", "b", "tr"])(
  "#2461 reserves plot space for legend placement %s",
  (pos) => {
    const chart = parseOoxmlChartXml(
      `<c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Branch</c:v></c:tx><c:val><c:v>5</c:v></c:val></c:ser></c:barChart></c:plotArea><c:legend><c:legendPos val="${pos}"/></c:legend></c:chart>`,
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
    const [, bar, swatch] = ctx.fillRect.mock.calls;
    if (!bar || !swatch) throw new Error("Expected bar and legend swatch");
    if (pos === "r" || pos === "tr") expect(swatch[0]).toBeGreaterThan(bar[0] + bar[2]);
    if (pos === "l") expect(swatch[0] + swatch[2]).toBeLessThan(bar[0]);
    if (pos === "t") expect(swatch[1] + swatch[3]).toBeLessThan(bar[1]);
    if (pos === "b") expect(swatch[1]).toBeGreaterThan(bar[1] + bar[3]);
    if (pos === "tr") expect(swatch[1]).toBeLessThan(150);
  },
);
