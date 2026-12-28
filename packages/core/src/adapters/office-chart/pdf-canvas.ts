/**
 * The part of a 2D canvas the chart renderer draws with, writing PDF operators instead of
 * pixels. Coordinates arrive top-down as on a canvas and leave bottom-up.
 */

export type PdfTextEncoder = (raw: string) => { font: string; literal: string };

/** Draws `text` with its baseline start at the origin. */
export type PdfChartText = (
  cmds: string[],
  text: string,
  style: { size: number; bold: boolean; color: string },
) => void;

type Matrix = [number, number, number, number, number, number];

interface State {
  matrix: Matrix;
  fillStyle: string;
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

  set fillStyle(value: string) {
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
  /** Corners stay square: a chart frame's radius is at most 12px. */
  roundRect(x: number, y: number, w: number, h: number): void {
    this.rect(x, y, w, h);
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

  private paintFill(path: string): void {
    const color = parseColor(this.state.fillStyle);
    if (color && path) this.cmds.push(`${operands(color)} rg ${path} f`);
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
    const color = parseColor(this.state.fillStyle);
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
