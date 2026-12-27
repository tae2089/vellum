import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { PptxGradientFill } from "./pptx-types.js";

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

// Bake a bounded pattern in local coordinates, including any off-center focus.
// Use Canvas to interpolate the original stops, preserving their alpha channels.
export function gradientPattern(
  ctx: CanvasRenderingContext2D,
  grad: PptxGradientFill,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  if (!grad.path || w <= 0 || h <= 0 || typeof ctx.createPattern !== "function") return;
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
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const value = gradientPosition(grad.path, (col + 0.5) / size, (row + 0.5) / size);
      const from = 4 * Math.round(value * (size - 1));
      const offset = (row * size + col) * 4;
      for (let channel = 0; channel < 4; channel++)
        out.data[offset + channel] = source[from + channel] ?? 0;
    }
  }
  g.putImageData(out, 0, 0);
  const pattern = ctx.createPattern(tile, "no-repeat");
  pattern?.setTransform({ a: w / size, d: h / size, e: x, f: y });
  return pattern;
}
