/**
 * The part of a 2D canvas the chart renderer draws with, writing PDF operators instead of
 * pixels. Coordinates arrive top-down as on a canvas and leave bottom-up.
 */

import type { ChartBounds } from "../office-chart-geometry.js";
import type { PptxGradientFill } from "../pptx/pptx-types.js";
import { pdfGradientContour } from "./chart-frame.js";

export type PdfTextEncoder = (raw: string) => { font: string; literal: string };

/** Draws `text` with its baseline start at the origin. */
export type PdfChartText = (
  cmds: string[],
  text: string,
  style: { size: number; bold: boolean; color: string },
) => void;

type Matrix = [number, number, number, number, number, number];
type PdfPathGradient = { gradient: PptxGradientFill; bounds: ChartBounds };

interface State {
  matrix: Matrix;
  fillStyle: string | PdfLinearGradient | PdfPathGradient;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  dash: number[];
}

/** A `#rgb`, `#rrggbb(aa)` or `rgb(a)()` colour over white; null when nothing would show. */
function parseColor(value: string): number[] | null {
  if (value === "transparent") return null;
  let channels = [0, 0, 0];
  let alpha = 1;
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value)?.[1];
  const parts = /^rgba?\(([^)]+)\)$/i.exec(value)?.[1]?.split(/[,/\s]+/);
  if (hex) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join("") : hex;
    channels = [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
    if (full.length === 8) alpha = Number.parseInt(full.slice(6), 16) / 255;
  } else if (parts) {
    channels = parts.slice(0, 3).map(Number);
    alpha = Number(parts[3] ?? 1);
  }
  if (alpha <= 0) return null;
  return channels.map((c) => (c * alpha + 255 * (1 - alpha)) / 255);
}

const operands = (rgb: readonly number[]) => rgb.map((v) => v.toFixed(3)).join(" ");

interface GradientStop {
  offset: number;
  rgb: number[];
}

class PdfLinearGradient {
  readonly stops: GradientStop[] = [];
  constructor(
    readonly x0: number,
    readonly y0: number,
    readonly x1: number,
    readonly y1: number,
  ) {}
  addColorStop(offset: number, color: string): void {
    const rgb = parseColor(color);
    if (rgb && offset >= 0 && offset <= 1) this.stops.push({ offset, rgb });
  }
}

function gradientSample(stops: readonly GradientStop[], fraction: number): readonly number[] {
  const first = stops[0];
  const last = stops.at(-1);
  if (!first || !last) return [0, 0, 0];
  const after = stops.findIndex(({ offset }) => offset > fraction);
  if (after === 0) return first.rgb;
  if (after < 0) return last.rgb;
  const left = stops[after - 1] ?? first;
  const right = stops[after] ?? last;
  const blend = (fraction - left.offset) / Math.max(1e-8, right.offset - left.offset);
  return left.rgb.map((c, i) => c + ((right.rgb[i] ?? c) - c) * blend);
}

const hexColor = (rgb: readonly number[]) =>
  `#${rgb
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

function fontOf(css: string): { size: number; bold: boolean } {
  return {
    size: Number(/(\d+(?:\.\d+)?)px/.exec(css)?.[1] ?? 10),
    bold: /\b(bold|[6-9]00)\b/.test(css),
  };
}

let probe: OffscreenCanvasRenderingContext2D | null | undefined;

/** As wide as the screen measures it where there is a canvas, else by Helvetica's averages. */
function textWidth(text: string, css: string): number {
  if (probe === undefined)
    probe =
      typeof OffscreenCanvas === "undefined" ? null : new OffscreenCanvas(1, 1).getContext("2d");
  if (probe) {
    probe.font = css;
    return probe.measureText(text).width;
  }
  const { size } = fontOf(css);
  return [...text].reduce((w, c) => w + size * (c.charCodeAt(0) > 0x7e ? 1 : 0.52), 0);
}

export class PdfChartCanvas {
  private state: State = {
    matrix: [1, 0, 0, 1, 0, 0],
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    dash: [],
  };
  private readonly stack: State[] = [];
  private path: string[] = [];
  private hasPoint = false;

  constructor(
    private readonly cmds: string[],
    private readonly pageH: number,
    private readonly encodeText: PdfTextEncoder,
    private readonly writeText?: PdfChartText,
  ) {}

  set fillStyle(value: string | PdfLinearGradient | PdfPathGradient) {
    this.state.fillStyle = value;
  }
  set strokeStyle(value: string) {
    this.state.strokeStyle = value;
  }
  set lineWidth(value: number) {
    this.state.lineWidth = value;
  }
  get font(): string {
    return this.state.font;
  }
  set font(value: string) {
    this.state.font = value;
  }
  set textAlign(value: string) {
    this.state.textAlign = value;
  }
  set textBaseline(value: string) {
    this.state.textBaseline = value;
  }
  set shadowColor(_value: string) {}
  set shadowBlur(_value: number) {}
  set shadowOffsetX(_value: number) {}
  set shadowOffsetY(_value: number) {}

  save(): void {
    this.stack.push({ ...this.state });
    this.cmds.push("q");
  }
  restore(): void {
    const previous = this.stack.pop();
    if (!previous) return;
    this.state = previous;
    this.cmds.push("Q");
  }
  translate(x: number, y: number): void {
    const [a, b, c, d, e, f] = this.state.matrix;
    this.state.matrix = [a, b, c, d, a * x + c * y + e, b * x + d * y + f];
  }
  rotate(angle: number): void {
    const [a, b, c, d, e, f] = this.state.matrix;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    this.state.matrix = [
      a * cos + c * sin,
      b * cos + d * sin,
      c * cos - a * sin,
      d * cos - b * sin,
      e,
      f,
    ];
  }
  setLineDash(dash: number[]): void {
    this.state.dash = dash;
  }
  measureText(text: string): { width: number } {
    return { width: textWidth(text, this.state.font) };
  }

  private point(x: number, y: number): string {
    const [a, b, c, d, e, f] = this.state.matrix;
    return `${(a * x + c * y + e).toFixed(2)} ${(this.pageH - (b * x + d * y + f)).toFixed(2)}`;
  }

  beginPath(): void {
    this.path = [];
    this.hasPoint = false;
  }
  moveTo(x: number, y: number): void {
    this.path.push(`${this.point(x, y)} m`);
    this.hasPoint = true;
  }
  lineTo(x: number, y: number): void {
    this.path.push(`${this.point(x, y)} ${this.hasPoint ? "l" : "m"}`);
    this.hasPoint = true;
  }
  closePath(): void {
    this.path.push("h");
  }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    this.path.push(`${this.point(x1, y1)} ${this.point(x2, y2)} ${this.point(x, y)} c`);
    this.hasPoint = true;
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.path.push(this.rectPath(x, y, w, h));
    this.hasPoint = true;
  }
  roundRect(x: number, y: number, w: number, h: number, radius = 0): void {
    const r = Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2);
    if (!Number.isFinite(r) || r <= 0) {
      this.rect(x, y, w, h);
      return;
    }
    const left = Math.min(x, x + w);
    const right = Math.max(x, x + w);
    const top = Math.min(y, y + h);
    const bottom = Math.max(y, y + h);
    const quarter = Math.PI / 2;
    this.moveTo(left + r, top);
    this.arc(right - r, top + r, r, -quarter, 0);
    this.arc(right - r, bottom - r, r, 0, quarter);
    this.arc(left + r, bottom - r, r, quarter, 2 * quarter);
    this.arc(left + r, top + r, r, 2 * quarter, 3 * quarter);
    this.closePath();
  }
  /** Clockwise on screen, as every caller draws it. */
  arc(x: number, y: number, r: number, start: number, end: number): void {
    const turn = Math.PI * 2;
    const sweep = end >= start ? Math.min(end - start, turn) : ((end - start) % turn) + turn;
    const steps = Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
    const step = sweep / steps;
    const k = (4 / 3) * Math.tan(step / 4) * r;
    this.lineTo(x + r * Math.cos(start), y + r * Math.sin(start));
    for (let i = 0; i < steps; i++) {
      const a = start + i * step;
      const b = a + step;
      this.bezierCurveTo(
        x + r * Math.cos(a) - k * Math.sin(a),
        y + r * Math.sin(a) + k * Math.cos(a),
        x + r * Math.cos(b) + k * Math.sin(b),
        y + r * Math.sin(b) - k * Math.cos(b),
        x + r * Math.cos(b),
        y + r * Math.sin(b),
      );
    }
  }

  private rectPath(x: number, y: number, w: number, h: number): string {
    const [a, b, c, d, e, f] = this.state.matrix;
    if (b === 0 && c === 0) {
      const left = (a * x + e).toFixed(2);
      const bottom = (this.pageH - (d * (y + h) + f)).toFixed(2);
      return `${left} ${bottom} ${(a * w).toFixed(2)} ${(d * h).toFixed(2)} re`;
    }
    const corners = [this.point(x, y), this.point(x + w, y), this.point(x + w, y + h)];
    return `${corners[0]} m ${corners[1]} l ${corners[2]} l ${this.point(x, y + h)} l h`;
  }

  clip(): void {
    this.cmds.push(`${this.path.join(" ")} W n`);
  }
  fill(): void {
    this.paintFill(this.path.join(" "));
  }
  stroke(): void {
    this.paintStroke(this.path.join(" "));
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.paintFill(this.rectPath(x, y, w, h));
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.paintStroke(this.rectPath(x, y, w, h));
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): PdfLinearGradient {
    return new PdfLinearGradient(x0, y0, x1, y1);
  }

  createChartPathGradient(gradient: PptxGradientFill, bounds: ChartBounds): PdfPathGradient {
    return { gradient, bounds };
  }

  private paintFill(path: string): void {
    const style = this.state.fillStyle;
    if (!path) return;
    if (style instanceof PdfLinearGradient) {
      this.paintGradient(path, style);
      return;
    }
    if (typeof style !== "string") {
      this.paintPathGradient(path, style);
      return;
    }
    const color = parseColor(style);
    if (color) this.cmds.push(`${operands(color)} rg ${path} f`);
  }

  private paintGradient(path: string, gradient: PdfLinearGradient): void {
    const dx = gradient.x1 - gradient.x0;
    const dy = gradient.y1 - gradient.y0;
    const length = Math.hypot(dx, dy);
    if (!length || !gradient.stops.length) return;
    const stops = [...gradient.stops].sort((a, b) => a.offset - b.offset);
    // Wide perpendicular strips are clipped by the original rounded/rectangular path.
    const nx = (-dy / length) * 20000;
    const ny = (dx / length) * 20000;
    const at = (fraction: number, direction: number) =>
      this.point(
        gradient.x0 + fraction * dx + direction * nx,
        gradient.y0 + fraction * dy + direction * ny,
      );
    this.cmds.push("q", `${path} W n`);
    for (let i = 0; i < 40; i++) {
      const from = i / 40;
      const to = (i + 1) / 40;
      const shade = operands(gradientSample(stops, (from + to) / 2));
      this.cmds.push(
        `${shade} rg ${at(from, 1)} m ${at(to, 1)} l ${at(to, -1)} l ${at(from, -1)} l h f`,
      );
    }
    this.cmds.push("Q");
  }
  private paintPathGradient(clip: string, { gradient, bounds }: PdfPathGradient): void {
    if (!gradient.path) return;
    const stops = gradient.stops.flatMap(({ color, pos }) => {
      const rgb = parseColor(color);
      return rgb ? [{ offset: pos, rgb }] : [];
    });
    if (!stops.length) return;
    const point = (x: number, y: number) => this.point(x, y);
    const bands = 48;
    this.cmds.push("q", `${clip} W n`, `${operands(gradientSample(stops, 1))} rg ${clip} f`);
    for (let i = bands; i > 0; i--) {
      const ring = pdfGradientContour(bounds, gradient.path, i / bands, point);
      const color = operands(gradientSample(stops, (i - 1) / bands));
      this.cmds.push(`${color} rg ${ring} f`);
    }
    this.cmds.push("Q");
  }

  private paintStroke(path: string): void {
    const color = parseColor(this.state.strokeStyle);
    if (!color || !path) return;
    const { dash, lineWidth } = this.state;
    const on = dash.length > 0 ? `[${dash.join(" ")}] 0 d ` : "";
    const off = on ? " [] 0 d" : "";
    this.cmds.push(`${operands(color)} RG ${lineWidth.toFixed(2)} w ${on}${path} S${off}`);
  }

  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    const style = this.state.fillStyle;
    const color = typeof style === "string" ? parseColor(style) : null;
    if (!text || !color) return;
    const { size, bold } = fontOf(this.state.font);
    const full = textWidth(text, this.state.font);
    const squeeze = maxWidth !== undefined && full > maxWidth ? maxWidth / full : 1;
    const { textAlign, textBaseline } = this.state;
    const anchor = textAlign === "center" ? 0.5 : textAlign === "right" ? 1 : 0;
    // From the canvas baseline asked for down to the alphabetic one.
    const drop = { middle: 0.35, top: 0.8, bottom: -0.2 }[textBaseline] ?? 0;
    const origin = this.point(x - full * squeeze * anchor, y + drop * size);
    const [a, b, c, d] = this.state.matrix;
    const linear = [a * squeeze, -b * squeeze, -c, d].map((v) => v.toFixed(4)).join(" ");
    if (this.writeText) {
      this.cmds.push(`q ${linear} ${origin} cm`);
      this.writeText(this.cmds, text, { size, bold, color: hexColor(color) });
      this.cmds.push("Q");
      return;
    }
    const encoded = this.encodeText(text);
    const turned = b !== 0 || c !== 0 || squeeze !== 1;
    const place = `${turned ? linear : "1 0 0 1"} ${origin} Tm`;
    this.cmds.push(
      `BT ${encoded.font} ${size.toFixed(1)} Tf ${operands(color)} rg ${place} ${encoded.literal} Tj ET`,
    );
  }
}
