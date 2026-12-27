import type { XlsxPatternFill } from "./xlsx-types.js";

const TILE_SIZE = 4;

/** One hex digit per tile row, one bit per pixel; set bits take the pattern colour. */
const PATTERN_TILES: Readonly<Record<string, string>> = {
  gray0625: "8000",
  gray125: "8020",
  lightgray: "8282",
  mediumgray: "a5a5",
  darkgray: "7d7d",
  darkhorizontal: "ff00",
  darkvertical: "cccc",
  darkdown: "c639",
  darkup: "c936",
  darkgrid: "cc33",
  darktrellis: "cf3f",
  lighthorizontal: "f000",
  lightvertical: "8888",
  lightdown: "8421",
  lightup: "1248",
  lightgrid: "f888",
  lighttrellis: "9669",
};

const tiles = new WeakMap<XlsxPatternFill, OffscreenCanvas>();

function paintTile(pattern: XlsxPatternFill): OffscreenCanvas | undefined {
  const rows = PATTERN_TILES[pattern.type];
  if (!rows || typeof OffscreenCanvas === "undefined") return undefined;
  const tile = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
  const ctx = tile.getContext("2d");
  if (!ctx) return undefined;
  ctx.fillStyle = pattern.bg;
  ctx.fillRect(0, 0, TILE_SIZE, TILE_SIZE);
  ctx.fillStyle = pattern.fg;
  for (let y = 0; y < TILE_SIZE; y++) {
    const bits = Number.parseInt(rows[y] ?? "0", 16);
    for (let x = 0; x < TILE_SIZE; x++) if (bits & (8 >> x)) ctx.fillRect(x, y, 1, 1);
  }
  return tile;
}

/** Paints a two-colour pattern; returns false where the caller has to use the blended colour. */
export function fillXlsxPattern(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  pattern: XlsxPatternFill,
): boolean {
  if (typeof ctx.createPattern !== "function") return false;
  const tile = tiles.get(pattern) ?? paintTile(pattern);
  if (!tile) return false;
  tiles.set(pattern, tile);
  const style = ctx.createPattern(tile, "repeat");
  if (!style) return false;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = style;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
  return true;
}
