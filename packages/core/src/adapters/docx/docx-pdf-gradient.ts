import { drawShape } from "./docx-drawing-shape.js";
import type { LayoutShape } from "./docx-layout-types.js";
import { PdfShapeCanvas } from "./docx-pdf-chart.js";

type Stop = { at: number; color: string };
/** The private parts of `PdfShapeCanvas` a gradient fill works with. */
type ShapePath = { path: string[]; cmds: string[] };

/** A flat colour beyond the ends, and this many steps between them. */
const BANDS = 48;
const FAR = 2000;

const channels = (color: string) =>
  [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16) / 255);

/** The colour of the stops at `t`, as a linear gradient gives it. */
function colorAt(stops: readonly Stop[], t: number): string {
  const after = stops.findIndex((stop) => stop.at >= t);
  const to = after < 0 ? stops[stops.length - 1] : stops[after];
  const from = after <= 0 ? to : stops[after - 1];
  if (!from || !to) return "0 0 0";
  const share = to.at > from.at ? (t - from.at) / (to.at - from.at) : 0;
  const [a, b] = [channels(from.color), channels(to.color)];
  return a.map((v, i) => (v + ((b[i] ?? v) - v) * share).toFixed(3)).join(" ");
}

/**
 * A linear gradient fill as bands across its axis, clipped to the shape (#3753). Radial and path
 * gradients still take their first colour.
 */
export class GradientShapeCanvas extends PdfShapeCanvas {
  override fill(): void {
    const ramp = this.fillStyle;
    const self = this as unknown as ShapePath;
    if (typeof ramp === "string" || !self.path.length) {
      super.fill();
      return;
    }
    const [x0 = 0, y0 = 0] = ramp.from.split(" ").map(Number);
    const [x1 = 0, y1 = 0] = ramp.to.split(" ").map(Number);
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (!(length > 0)) {
      super.fill();
      return;
    }
    const stops = [...ramp.stops].sort((a, b) => a.at - b.at);
    const [ux, uy] = [(x1 - x0) / length, (y1 - y0) / length];
    const corner = (along: number, across: number) =>
      `${(x0 + ux * along - uy * across).toFixed(2)} ${(y0 + uy * along + ux * across).toFixed(2)}`;
    const out = [`q ${self.path.join(" ")} W n`];
    for (let i = -1; i <= BANDS; i++) {
      // The first and the last band carry the end colours as far as the shape reaches.
      const a = i < 0 ? -FAR : (length * i) / BANDS;
      const b = i === BANDS ? length + FAR : (length * (i + 1)) / BANDS;
      const t = Math.min(1, Math.max(0, (i + 0.5) / BANDS));
      out.push(
        `${colorAt(stops, t)} rg ${corner(a, -FAR)} m ${corner(b + 1.2, -FAR)} l ${corner(b + 1.2, FAR)} l ${corner(a, FAR)} l f`,
      );
    }
    self.cmds.push(...out, "Q");
  }
}

/** A shape's outline and fill drawn by the screen's `drawShape` on a PDF canvas (#3558, #3753). */
export function drawShapePathPdf(cmds: string[], shape: LayoutShape, pageH: number): void {
  const canvas = new GradientShapeCanvas(cmds, pageH);
  drawShape(canvas as unknown as CanvasRenderingContext2D, { ...shape, text: undefined });
}
