import {
  PdfChartCanvas,
  type PdfChartText,
  type PdfTextEncoder,
} from "../office-chart/pdf-canvas.js";
import { resolveUnsupportedChartLabel } from "../office-chart-geometry.js";
import { renderOoxmlChartToCanvas } from "../office-chart-render.js";
import { drawShape } from "./docx-drawing-shape.js";
import type { LayoutChart } from "./docx-layout.js";
import type { LayoutShape } from "./docx-layout-types.js";
import { strokeDocxBorderEdge } from "./docx-para/edge-stroke.js";
import type { DocxBorderEdge } from "./docx-types.js";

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

/**
 * A shape's outline, fill and flips, drawn by the viewer's own `drawShape` on a canvas that writes
 * PDF (#3558). Its text is left to the caller, which keeps it searchable.
 */
export function drawShapePathPdf(cmds: string[], shape: LayoutShape, pageH: number): void {
  const canvas = new PdfShapeCanvas(cmds, pageH);
  drawShape(canvas as unknown as CanvasRenderingContext2D, { ...shape, text: undefined });
}

/**
 * One border edge between two points of the PDF page, dashed, double or wavy as the screen
 * strokes it (#3489). The page's own y axis is passed through by drawing it upside down.
 */
export function borderEdgePdf(
  edge: DocxBorderEdge,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): string {
  const cmds: string[] = [];
  const canvas = new PdfShapeCanvas(cmds, 0) as unknown as CanvasRenderingContext2D;
  strokeDocxBorderEdge(canvas, edge, x1, -y1, x2, -y2);
  return cmds.join("\n");
}

type Matrix = [number, number, number, number, number, number];
type Gradient = { stops: string[]; addColorStop: (at: number, color: string) => void };

/** `#rgb` or `#rrggbb` as PDF operands; black for anything else. */
function operands(color: string): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1] ?? "000000";
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return [0, 2, 4]
    .map((i) => (Number.parseInt(full.slice(i, i + 2), 16) / 255).toFixed(3))
    .join(" ");
}

/**
 * The path part of a 2D canvas, writing PDF operators: coordinates arrive top-down and leave
 * bottom-up. A gradient fill is painted in its first colour.
 */
export class PdfShapeCanvas {
  fillStyle: string | Gradient = "#000000";
  strokeStyle = "#000000";
  lineWidth = 1;
  private dash: number[] = [];
  private matrix: Matrix = [1, 0, 0, 1, 0, 0];
  private readonly saved: Array<[Matrix, number[]]> = [];
  private path: string[] = [];
  private last: [number, number] = [0, 0];

  constructor(
    private readonly cmds: string[],
    private readonly pageH: number,
  ) {}

  save(): void {
    this.saved.push([this.matrix, this.dash]);
  }
  restore(): void {
    const [matrix, dash] = this.saved.pop() ?? [this.matrix, this.dash];
    this.matrix = matrix;
    this.dash = dash;
  }
  private transform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    const [p, q, r, s, t, u] = this.matrix;
    this.matrix = [
      p * a + r * b,
      q * a + s * b,
      p * c + r * d,
      q * c + s * d,
      p * e + r * f + t,
      q * e + s * f + u,
    ];
  }
  translate(x: number, y: number): void {
    this.transform(1, 0, 0, 1, x, y);
  }
  rotate(angle: number): void {
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    this.transform(c, s, -s, c, 0, 0);
  }
  scale(x: number, y: number): void {
    this.transform(x, 0, 0, y, 0, 0);
  }
  setLineDash(dash: number[]): void {
    this.dash = dash;
  }
  createLinearGradient(): Gradient {
    const stops: string[] = [];
    return { stops, addColorStop: (_at, color) => stops.push(color) };
  }

  private point(x: number, y: number): string {
    const [a, b, c, d, e, f] = this.matrix;
    return `${(a * x + c * y + e).toFixed(2)} ${(this.pageH - (b * x + d * y + f)).toFixed(2)}`;
  }
  beginPath(): void {
    this.path = [];
  }
  moveTo(x: number, y: number): void {
    this.path.push(`${this.point(x, y)} m`);
    this.last = [x, y];
  }
  lineTo(x: number, y: number): void {
    this.path.push(`${this.point(x, y)} ${this.path.length ? "l" : "m"}`);
    this.last = [x, y];
  }
  closePath(): void {
    this.path.push("h");
  }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    this.path.push(`${this.point(x1, y1)} ${this.point(x2, y2)} ${this.point(x, y)} c`);
    this.last = [x, y];
  }
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void {
    const [px, py] = this.last;
    const third = (from: number, control: number) => from + ((control - from) * 2) / 3;
    this.bezierCurveTo(third(px, cx), third(py, cy), third(x, cx), third(y, cy), x, y);
  }
  rect(x: number, y: number, w: number, h: number): void {
    const [a, b, c, d, e, f] = this.matrix;
    if (b === 0 && c === 0 && a > 0 && d > 0) {
      const at = `${(a * x + e).toFixed(2)} ${(this.pageH - (d * (y + h) + f)).toFixed(2)}`;
      this.path.push(`${at} ${(a * w).toFixed(2)} ${(d * h).toFixed(2)} re`);
      return;
    }
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
  roundRect(x: number, y: number, w: number, h: number, radius: number | number[] = 0): void {
    const r = Math.min(Array.isArray(radius) ? (radius[0] ?? 0) : radius, w / 2, h / 2);
    const quarter = Math.PI / 2;
    this.moveTo(x + r, y);
    this.arc(x + w - r, y + r, r, -quarter, 0);
    this.arc(x + w - r, y + h - r, r, 0, quarter);
    this.arc(x + r, y + h - r, r, quarter, Math.PI);
    this.arc(x + r, y + r, r, Math.PI, Math.PI + quarter);
    this.closePath();
  }
  arc(x: number, y: number, r: number, from: number, to: number, anticlockwise = false): void {
    this.ellipse(x, y, r, r, 0, from, to, anticlockwise);
  }
  ellipse(
    x: number,
    y: number,
    rx: number,
    ry: number,
    tilt: number,
    from: number,
    to: number,
    anticlockwise = false,
  ): void {
    const turn = Math.PI * 2;
    let sweep = to - from;
    if (anticlockwise)
      sweep = sweep <= -turn ? -turn : (sweep % turn) - (sweep % turn > 0 ? turn : 0);
    else sweep = sweep >= turn ? turn : (sweep % turn) + (sweep % turn < 0 ? turn : 0);
    const steps = Math.max(1, Math.ceil(Math.abs(sweep) / (turn / 4)));
    const step = sweep / steps;
    const k = (4 / 3) * Math.tan(step / 4);
    const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
    const at = (u: number, v: number): [number, number] => [x + u * c - v * s, y + u * s + v * c];
    this.lineTo(...at(rx * Math.cos(from), ry * Math.sin(from)));
    for (let i = 0; i < steps; i++) {
      const a = from + i * step;
      const b = a + step;
      this.bezierCurveTo(
        ...at(rx * (Math.cos(a) - k * Math.sin(a)), ry * (Math.sin(a) + k * Math.cos(a))),
        ...at(rx * (Math.cos(b) + k * Math.sin(b)), ry * (Math.sin(b) - k * Math.cos(b))),
        ...at(rx * Math.cos(b), ry * Math.sin(b)),
      );
    }
  }

  fill(): void {
    const style = this.fillStyle;
    const color = typeof style === "string" ? style : (style.stops[0] ?? "#000000");
    if (this.path.length && color !== "transparent")
      this.cmds.push(`${operands(color)} rg ${this.path.join(" ")} f`);
  }
  stroke(): void {
    if (!this.path.length || this.strokeStyle === "transparent") return;
    const dash = this.dash.length ? `[${this.dash.join(" ")}] 0 d ` : "";
    const path = `${this.path.join(" ")} S${dash ? " [] 0 d" : ""}`;
    this.cmds.push(
      `${operands(this.strokeStyle)} RG ${this.lineWidth.toFixed(2)} w ${dash}${path}`,
    );
  }
}
