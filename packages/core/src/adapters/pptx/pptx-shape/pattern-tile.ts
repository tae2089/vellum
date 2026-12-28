type Pixel = (x: number, y: number) => boolean;
interface PatternTile {
  size: number;
  ink: Pixel;
}

const tile = (size: number, ink: Pixel): PatternTile => ({ size, ink });
const mod = (n: number, period: number) => ((n % period) + period) % period;
const stripe = (n: number, period: number, width = 1) => mod(n, period) < width;

function lines(
  direction: "h" | "v" | "down" | "up",
  spacing: number,
  thickness: number,
  dash = false,
): PatternTile {
  const across = {
    h: (_: number, y: number) => y,
    v: (x: number) => x,
    down: (x: number, y: number) => x - y,
    up: (x: number, y: number) => x + y,
  }[direction];
  return tile(
    dash ? 16 : spacing,
    (x, y) =>
      stripe(across(x, y), spacing, thickness) &&
      (!dash || stripe(direction === "v" ? y : x, 8, 5)),
  );
}

const check = (size: number) =>
  tile(size * 2, (x, y) => (Math.floor(x / size) + Math.floor(y / size)) % 2 === 0);
const grid = (size: number, width = 1) => tile(size, (x, y) => x < width || y < width);
const diamond = (x: number, y: number, center: number) =>
  Math.abs(x - center) + Math.abs(y - center);
const smallConfetti = new Set([1, 7, 14, 30, 41, 56, 62, 73, 94, 99, 116, 128, 142]);
const largeConfetti = [
  [1, 1, 3, 2],
  [10, 2, 2, 4],
  [5, 6, 3, 3],
  [12, 10, 3, 2],
  [1, 12, 4, 3],
] as const;
const waveHeight = (x: number) => 4 + Math.round(2 * Math.sin((x * Math.PI) / 6));

const patterns: Readonly<Record<string, PatternTile>> = {
  horz: lines("h", 8, 2),
  vert: lines("v", 8, 2),
  lthorz: lines("h", 8, 1),
  ltvert: lines("v", 8, 1),
  dkhorz: lines("h", 6, 3),
  dkvert: lines("v", 6, 3),
  narhorz: lines("h", 4, 1),
  narvert: lines("v", 4, 1),
  dashhorz: lines("h", 8, 1, true),
  dashvert: lines("v", 8, 1, true),
  dndiag: lines("down", 8, 1),
  updiag: lines("up", 8, 1),
  ltdndiag: lines("down", 12, 1),
  ltupdiag: lines("up", 12, 1),
  dkdndiag: lines("down", 8, 3),
  dkupdiag: lines("up", 8, 3),
  wddndiag: lines("down", 12, 3),
  wdupdiag: lines("up", 12, 3),
  dashdndiag: lines("down", 8, 2, true),
  dashupdiag: lines("up", 8, 2, true),
  cross: grid(8, 2),
  smgrid: grid(4),
  lggrid: grid(12),
  diagcross: tile(8, (x, y) => stripe(x - y, 8) || stripe(x + y, 8)),
  smcheck: check(2),
  lgcheck: check(4),
  dotgrid: tile(6, (x, y) => x === 0 && y === 0),
  smconfetti: tile(12, (x, y) => smallConfetti.has(y * 12 + x)),
  lgconfetti: tile(16, (x, y) =>
    largeConfetti.some(([l, t, w, h]) => x >= l && x < l + w && y >= t && y < t + h),
  ),
  horzbrick: tile(16, (x, y) => stripe(y, 8) || stripe(x + (y >= 8 ? 8 : 0), 16)),
  diagbrick: tile(
    16,
    (x, y) => stripe(x - y, 8, 2) || stripe(x + y + (stripe(x - y, 16, 8) ? 0 : 8), 16, 2),
  ),
  soliddmnd: tile(8, (x, y) => diamond(x, y, 4) <= 3),
  opendmnd: tile(8, (x, y) => diamond(x, y, 4) === 3),
  dotdmnd: tile(8, (x, y) => diamond(x, y, 4) === 3 && (x % 2 === 0 || y === 4)),
  plaid: tile(12, (x, y) => x < 2 || y < 2 || (x < 6 && y < 6 && (x + y) % 2 === 0)),
  sphere: tile(12, (x, y) => {
    const r = (x - 5.5) ** 2 + (y - 5.5) ** 2;
    return (r >= 12 && r <= 23) || (x >= 4 && x <= 6 && y === 3);
  }),
  weave: tile(12, (x, y) => (x < 6 === y < 6 ? stripe(x, 3) : stripe(y, 3))),
  divot: tile(
    12,
    (x, y) =>
      ((y === 4 || y === 10) && stripe(x - y, 6)) ||
      ((y === 5 || y === 11) && stripe(x - y + 1, 6, 3)),
  ),
  shingle: tile(12, (x, y) => stripe(y, 6) || mod(x + Math.floor(y / 6) * 6 + (y % 6), 12) === 0),
  wave: tile(12, (x, y) => y === waveHeight(x) || y === waveHeight(x) + 6),
  trellis: tile(12, (x, y) => stripe(x - y, 6, 2) || stripe(x + y, 6, 2)),
  zigzag: tile(12, (x, y) => y % 6 === Math.min(x, 12 - x) % 6),
};

function densityRank(x: number, y: number): number {
  const order = [0, 2, 3, 1];
  let rank = 0;
  for (let bit = 0; bit < 3; bit++) {
    const quadrant = ((y >> bit) & 1) * 2 + ((x >> bit) & 1);
    rank = rank * 4 + (order[quadrant] ?? 0);
  }
  return rank;
}

/** One seamless raster tile in slide units. Unknown names retain a neutral stipple fallback. */
export function patternTile(preset: string, fgRatio: number): PatternTile {
  const key = preset.toLowerCase();
  if (Object.hasOwn(patterns, key)) {
    const known = patterns[key];
    if (known) return known;
  }
  const target = Math.max(1, Math.min(63, Math.round(fgRatio * 64)));
  return tile(8, (x, y) => densityRank(x, y) < target);
}
