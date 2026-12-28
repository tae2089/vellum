import type { DocxBorderEdge } from "../docx-types.js";

const DASH_PATTERNS: ReadonlyMap<string, readonly number[]> = new Map([
  ["dotted", [1, 2]],
  ["dashed", [4, 2]],
  ["dashsmallgap", [4, 1]],
  ["dotdash", [4, 2, 1, 2]],
  ["dotdotdash", [4, 2, 1, 2, 1, 2]],
]);

function strokeOffsets(style: string, gap: number): number[] {
  if (style === "double" || style === "doublewave") return [-gap, gap];
  if (style === "triple") return [-2 * gap, 0, 2 * gap];
  return [0];
}

function wavePath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dx: number,
  dy: number,
  size: number,
) {
  const length = Math.hypot(dx, dy);
  const step = Math.max(1, length / 4096);
  const wavelength = Math.max(8, size * 7);
  const amplitude = Math.max(1.5, size * 1.2);
  for (let s = step; s < length; s += step) {
    const normal = Math.sin((s * 2 * Math.PI) / wavelength) * amplitude;
    ctx.lineTo(x + (dx * s - dy * normal) / length, y + (dy * s + dx * normal) / length);
  }
}

export function strokeDocxBorderEdge(
  ctx: CanvasRenderingContext2D,
  edge: DocxBorderEdge,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  const style = edge.style ?? "";
  const dashes = DASH_PATTERNS.get(style);
  const wave = style === "wave" || style === "doublewave";
  const gap = Math.max(1.25, edge.sizePt) * (style === "doublewave" ? 1.6 : 1);
  ctx.save();
  ctx.strokeStyle = edge.color;
  ctx.lineWidth = edge.sizePt;
  if (dashes) ctx.setLineDash(dashes.map((step) => step * Math.max(0.75, edge.sizePt)));
  ctx.beginPath();
  for (const offset of strokeOffsets(style, gap)) {
    const x = x1 + (x1 === x2 ? offset : 0);
    const y = y1 + (y1 === y2 ? offset : 0);
    const dx = x2 - x1;
    const dy = y2 - y1;
    ctx.moveTo(x, y);
    if (wave) wavePath(ctx, x, y, dx, dy, edge.sizePt);
    ctx.lineTo(x + dx, y + dy);
  }
  ctx.stroke();
  ctx.restore();
}

export function strokeDocxRunBorder(
  ctx: CanvasRenderingContext2D,
  border: DocxBorderEdge,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const style = border.style ?? "";
  if (DASH_PATTERNS.has(style) || strokeOffsets(style, 1).length > 1 || style === "wave") {
    strokeDocxBorderEdge(ctx, border, x, y, x + width, y);
    strokeDocxBorderEdge(ctx, border, x + width, y, x + width, y + height);
    strokeDocxBorderEdge(ctx, border, x + width, y + height, x, y + height);
    strokeDocxBorderEdge(ctx, border, x, y + height, x, y);
  } else {
    ctx.strokeStyle = border.color;
    ctx.lineWidth = border.sizePt;
    ctx.strokeRect(x, y, width, height);
  }
}
