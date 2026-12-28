import {
  PdfChartCanvas,
  type PdfChartText,
  type PdfTextEncoder,
} from "../office-chart/pdf-canvas.js";
import { resolveUnsupportedChartLabel } from "../office-chart-geometry.js";
import { renderOoxmlChartToCanvas } from "../office-chart-render.js";
import type { LayoutChart } from "./docx-layout.js";

export type { PdfChartText, PdfTextEncoder } from "../office-chart/pdf-canvas.js";

/**
 * Renders a chart into PDF vector commands by running the viewer's own canvas renderer on a
 * canvas that writes PDF, so order, axes, clipping and labels match the screen (#3472).
 * `writeText` draws a label at the origin; without it the label is one string of `encodeText`.
 */
export function drawChartCmdsPdf(
  cmds: string[],
  ch: LayoutChart,
  pageH: number,
  encodeText: PdfTextEncoder,
  onWarning?: (msg: string) => void,
  writeText?: PdfChartText,
): void {
  if (ch.chart.type === "unsupported") {
    const label = resolveUnsupportedChartLabel(ch.chart);
    onWarning?.(`PDF export: ${label}${ch.chart.title ? ` (${ch.chart.title})` : ""}`);
  }
  const canvas = new PdfChartCanvas(cmds, pageH, encodeText, writeText);
  const { x, y, width, height } = ch;
  renderOoxmlChartToCanvas(canvas as unknown as CanvasRenderingContext2D, ch.chart, {
    x,
    y,
    width,
    height,
  });
}
