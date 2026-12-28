import { expect, test, vi } from "vitest";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2916 preserves line breaks in a saved category name", () => {
  const chart = parseOoxmlChartXml(
    '<c:chart><c:plotArea><c:barChart><c:ser><c:cat><c:v>First half&#10;2024</c:v><c:v>Second half&#10;2024</c:v></c:cat><c:val><c:v>3</c:v><c:v>5</c:v></c:val></c:ser></c:barChart><c:valAx><c:delete val="1"/></c:valAx></c:plotArea></c:chart>',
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
    measureText: () => ({ width: 24 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const labels = ctx.fillText.mock.calls;
  expect(labels.map(([text]) => text)).toEqual(["First half", "2024", "Second half", "2024"]);
  expect(labels[0]?.[1]).toBe(labels[1]?.[1]);
  expect(labels[1]?.[2]).toBeGreaterThan(labels[0]?.[2]);
});
