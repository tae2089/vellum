const SIDE = 8;
const PATTERN_PERCENT =
  /^pct(5|10|12|15|20|25|30|35|37|40|45|50|55|60|62|65|70|75|80|85|87|90|95)$/;

/** Ordered dither distributes the foreground dots evenly through the pattern. */
function dotOrder(x: number, y: number): number {
  let order = 0;
  for (let bit = 0; bit < 3; bit++) {
    const u = (x >> bit) & 1;
    const v = (y >> bit) & 1;
    order = order * 4 + ((u ^ v) * 2 + v);
  }
  return order;
}

const STRIPES = new Map<string, (x: number, y: number, step: number, stroke: number) => boolean>([
  ["HorzStripe", (_x, y, step, stroke) => y % step < stroke],
  ["VertStripe", (x, _y, step, stroke) => x % step < stroke],
  ["ReverseDiagStripe", (x, y, step, stroke) => (x + y) % step < stroke],
  ["DiagStripe", (x, y, step, stroke) => (x - y + SIDE) % step < stroke],
  ["HorzCross", (x, y, step, stroke) => x % step < stroke || y % step < stroke],
  ["DiagCross", (x, y, step, stroke) => (x + y) % step < stroke || (x - y + SIDE) % step < stroke],
]);

export function docxShadingTile(pattern: string): boolean[] | undefined {
  const pct = PATTERN_PERCENT.exec(pattern)?.[1];
  if (pct) {
    const limit = Math.round((Number(pct) / 100) * SIDE ** 2);
    return Array.from({ length: SIDE ** 2 }, (_, i) => dotOrder(i % SIDE, i >> 3) < limit);
  }
  const isThin = pattern.startsWith("thin");
  const key = isThin ? pattern.slice(4) : pattern[0]?.toUpperCase() + pattern.slice(1);
  const stripe = STRIPES.get(key);
  if (!stripe) return undefined;
  return Array.from({ length: SIDE ** 2 }, (_, i) =>
    stripe(i % SIDE, i >> 3, isThin ? 4 : 8, isThin ? 1 : 2),
  );
}

export function docxShadingFill(
  ctx: CanvasRenderingContext2D,
  shading: { pattern: string; color: string },
): CanvasPattern | null {
  const cells = docxShadingTile(shading.pattern);
  if (!cells) return null;
  const tile =
    typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(SIDE, SIDE)
      : ctx.canvas.ownerDocument.createElement("canvas");
  tile.width = SIDE;
  tile.height = SIDE;
  const pixels = tile.getContext("2d");
  if (!pixels) return null;
  pixels.fillStyle = shading.color;
  cells.forEach((on, i) => {
    if (on) pixels.fillRect(i % SIDE, i >> 3, 1, 1);
  });
  return ctx.createPattern(tile, "repeat");
}

export function paintDocxShading(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; width: number; height: number },
  shading?: string,
  shadingPattern?: { pattern: string; color: string },
): void {
  const { x, y, width, height } = rect;
  if (shading) {
    ctx.fillStyle = shading;
    ctx.fillRect(x, y, width, height);
  }
  if (!shadingPattern) return;
  const fill = docxShadingFill(ctx, shadingPattern);
  if (!fill) return;
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, width, height);
}
