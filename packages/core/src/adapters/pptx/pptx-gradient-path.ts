import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { parseDrawingPercent } from "./pptx-shape/drawing-percent.js";
import type { PptxGradientFill, PptxTextBox } from "./pptx-types.js";

type PptxGradientTransform = Pick<PptxTextBox, "rot" | "flipH" | "flipV">;

function frameMatrix(frame: PptxGradientTransform, cx: number, cy: number): DOMMatrix {
  return new DOMMatrix()
    .translate(cx, cy)
    .rotate(frame.rot ?? 0)
    .scale(frame.flipH ? -1 : 1, frame.flipV ? -1 : 1)
    .translate(-cx, -cy);
}

function relativeFrame(
  frame: NonNullable<PptxGradientFill["frame"]>,
  child: PptxGradientTransform | undefined,
  childX: number,
  childY: number,
): DOMMatrix | undefined {
  if (typeof DOMMatrix === "undefined") return;
  if (!child?.rot && !child?.flipH && !child?.flipV && !frame.rot && !frame.flipH && !frame.flipV)
    return;
  return frameMatrix(child ?? {}, childX, childY)
    .inverse()
    .multiply(frameMatrix(frame, frame.x + frame.width / 2, frame.y + frame.height / 2));
}

export function parseGradientPath(xml: string): Pick<PptxGradientFill, "path"> {
  const node = matchTagBlocks(xml, "a:path")[0];
  if (!node) return {};
  const kind = getXmlAttr(node.header, "path");
  if (kind !== "circle" && kind !== "rect") return {};
  const rect = matchTagBlocks(node.body, "a:fillToRect")[0];
  function ratio(side: string) {
    const raw = rect ? getXmlAttr(rect.header, side) : null;
    const n = raw ? Number.parseFloat(raw) / (raw.endsWith("%") ? 100 : 100000) : 0.5;
    return Number.isFinite(n) ? n : 0.5;
  }
  return { path: { kind, l: ratio("l"), t: ratio("t"), r: ratio("r"), b: ratio("b") } };
}

export function parseGradientTiling(
  header: string,
  body: string,
): Pick<PptxGradientFill, "tileRect" | "flip" | "rotWithShape"> {
  const rotate = getXmlAttr(header, "rotWithShape");
  const rawFlip = getXmlAttr(header, "flip");
  const flip = rawFlip === "x" || rawFlip === "y" || rawFlip === "xy" ? rawFlip : undefined;
  const node = matchTagBlocks(body, "a:tileRect")[0];
  const ratio = (side: string) => parseDrawingPercent(getXmlAttr(node?.header ?? "", side)) ?? 0;
  const rect = { l: ratio("l"), t: ratio("t"), r: ratio("r"), b: ratio("b") };
  const rectValid = Object.values(rect).some(Boolean) && rect.l + rect.r < 1 && rect.t + rect.b < 1;
  return {
    ...(flip ? { flip } : {}),
    ...(rectValid ? { tileRect: rect } : {}),
    ...(rotate === "0" || rotate === "false" ? { rotWithShape: false } : {}),
  };
}

function distance(value: number, from: number, to: number) {
  if (value < from && from > 0) return (from - value) / from;
  if (value > 1 - to && to > 0) return (value - 1 + to) / to;
  return 0;
}

export function gradientPosition(
  path: NonNullable<PptxGradientFill["path"]>,
  x: number,
  y: number,
) {
  const dx = distance(x, path.l, path.r);
  const dy = distance(y, path.t, path.b);
  return Math.min(1, path.kind === "rect" ? Math.max(dx, dy) : Math.hypot(dx, dy));
}

function tileCoordinate(value: number, start: number, length: number, flip: boolean): number {
  const scaled = (value - start) / length;
  const index = Math.floor(scaled);
  const remainder = scaled - index;
  return flip && index % 2 !== 0 ? 1 - remainder : remainder;
}

function gradientSampler(grad: PptxGradientFill, w: number, h: number) {
  const { path, tileRect: rect, flip } = grad;
  const tw = rect ? 1 - rect.l - rect.r : 1;
  const th = rect ? 1 - rect.t - rect.b : 1;
  const angle = (grad.angleDeg * Math.PI) / 180;
  const dx = Math.cos(angle) * w * tw;
  const dy = Math.sin(angle) * h * th;
  const extent = Math.abs(dx) + Math.abs(dy);
  return (x: number, y: number) => {
    const u = rect ? tileCoordinate(x, rect.l, tw, Boolean(flip?.includes("x"))) : x;
    const v = rect ? tileCoordinate(y, rect.t, th, Boolean(flip?.includes("y"))) : y;
    if (path) return gradientPosition(path, u, v);
    return Math.max(0, Math.min(1, 0.5 + ((u - 0.5) * dx + (v - 0.5) * dy) / extent));
  };
}

function worldSampler(
  grad: PptxGradientFill,
  w: number,
  h: number,
  transform?: PptxGradientTransform,
) {
  if (!transform?.rot && !transform?.flipH && !transform?.flipV) return gradientSampler(grad, w, h);
  const rotation = ((transform.rot ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const width = Math.abs(cos) * w + Math.abs(sin) * h;
  const height = Math.abs(sin) * w + Math.abs(cos) * h;
  const sample = gradientSampler(grad, width, height);
  const sw = (transform.flipH ? -1 : 1) * w;
  const sh = (transform.flipV ? -1 : 1) * h;
  return (x: number, y: number) => {
    const dx = (x - 0.5) * sw;
    const dy = (y - 0.5) * sh;
    return sample(0.5 + (cos * dx - sin * dy) / width, 0.5 + (sin * dx + cos * dy) / height);
  };
}

// Bake a bounded pattern in local coordinates, including tiling and any off-center focus.
// Use Canvas to interpolate the original stops, preserving their alpha channels.
export function gradientPattern(
  ctx: CanvasRenderingContext2D,
  grad: PptxGradientFill,
  x: number,
  y: number,
  w: number,
  h: number,
  fixed?: PptxGradientTransform,
  placement?: DOMMatrix,
) {
  if (w <= 0 || h <= 0 || typeof ctx.createPattern !== "function") return;
  if (typeof OffscreenCanvas === "undefined" && typeof document === "undefined") return;
  const size = 256;
  const tile =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(size, size)
      : document.createElement("canvas");
  tile.width = tile.height = size;
  const g = tile.getContext("2d") as CanvasRenderingContext2D | null;
  if (!g) return;
  const ramp = g.createLinearGradient(0, 0, size, 0);
  for (const stop of grad.stops) ramp.addColorStop(stop.pos, stop.color);
  g.fillStyle = ramp;
  g.fillRect(0, 0, size, 1);
  const source = g.getImageData(0, 0, size, 1).data;
  const out = g.createImageData(size, size);
  const sample = worldSampler(grad, w, h, fixed);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const value = sample((col + 0.5) / size, (row + 0.5) / size);
      const from = 4 * Math.round(value * (size - 1));
      const offset = (row * size + col) * 4;
      for (let channel = 0; channel < 4; channel++)
        out.data[offset + channel] = source[from + channel] ?? 0;
    }
  }
  g.putImageData(out, 0, 0);
  const pattern = ctx.createPattern(tile, "no-repeat");
  pattern?.setTransform(
    placement?.translate(x, y).scale(w / size, h / size) ?? {
      a: w / size,
      d: h / size,
      e: x,
      f: y,
    },
  );
  return pattern;
}

/** Creates a Canvas linear gradient fill (falling back to the first stop color in mocks) (#1456). */
export function resolveLinearGradientFill(
  ctx: CanvasRenderingContext2D,
  grad: PptxGradientFill,
  x: number,
  y: number,
  w: number,
  h: number,
  transform?: PptxGradientTransform,
): string | CanvasGradient | CanvasPattern {
  const first = grad.stops[0]?.color ?? "#cbd5e1";
  if (typeof ctx.createLinearGradient !== "function" || grad.stops.length < 2) return first;
  const frame = grad.frame;
  const placement = frame ? relativeFrame(frame, transform, x + w / 2, y + h / 2) : undefined;
  const fixed = grad.rotWithShape === false ? (frame ?? transform) : undefined;
  if (frame) ({ x, y, width: w, height: h } = frame);
  if (grad.path || grad.tileRect)
    return gradientPattern(ctx, grad, x, y, w, h, fixed, placement) ?? first;
  const rad = ((grad.angleDeg - (fixed?.rot ?? 0)) * Math.PI) / 180;
  const dx = Math.cos(rad) * (fixed?.flipH ? -1 : 1);
  const dy = Math.sin(rad) * (fixed?.flipV ? -1 : 1);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const from = { x: cx - dx * half, y: cy - dy * half };
  const to = { x: cx + dx * half, y: cy + dy * half };
  const start = placement?.transformPoint(from) ?? from;
  const end = placement?.transformPoint(to) ?? to;
  const canvasGrad = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
  for (const s of grad.stops) {
    canvasGrad.addColorStop(Math.max(0, Math.min(1, s.pos)), s.color);
  }
  return canvasGrad;
}
