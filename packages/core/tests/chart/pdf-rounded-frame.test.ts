import { expect, test } from "vitest";
import { PdfChartCanvas } from "../../src/adapters/office-chart/pdf-canvas.js";

test("#3561 PDF chart path uses four cubic corner curves and closes the contour", () => {
  const ops: string[] = [];
  const canvas = new PdfChartCanvas(ops, 200, (text) => ({ font: "/F1", literal: `(${text})` }));
  canvas.beginPath();
  canvas.roundRect(10, 20, 80, 40, 12);
  canvas.stroke();
  const stroke = ops.at(-1) ?? "";
  expect(stroke).toContain("22.00 180.00 m");
  expect(stroke.match(/ c\b/g)).toHaveLength(4);
  expect(stroke).toMatch(/ h S$/);
});

test("#3561 rectangular frame and zero-radius fallback remain square", () => {
  const ops: string[] = [];
  const canvas = new PdfChartCanvas(ops, 200, () => ({ font: "/F1", literal: "()" }));
  canvas.beginPath();
  canvas.roundRect(10, 20, 80, 40, 0);
  canvas.stroke();
  expect(ops.at(-1)).toContain("10.00 140.00 80.00 40.00 re S");
});
