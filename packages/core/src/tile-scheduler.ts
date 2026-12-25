export type TileKey = string;

export interface TileRect {
  key: TileKey;
  pageIndex: number;
  col: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

export interface ViewportBounds {
  scrollLeft: number;
  scrollTop: number;
  width: number;
  height: number;
}

export interface TileScheduleOptions {
  tileSize?: number;
  minZoomForTiling?: number;
  overscan?: number;
  rotation?: number;
}

const DEFAULT_TILE_SIZE = 512;
const DEFAULT_MIN_ZOOM = 2.5;
const DEFAULT_OVERSCAN = 1;

export function makeTileKey(
  pageIndex: number,
  col: number,
  row: number,
  scale: number,
  rotation = 0,
  fullWidth = 0,
  fullHeight = 0,
  tileSize = DEFAULT_TILE_SIZE,
): TileKey {
  return `${pageIndex}:${scale.toFixed(2)}:r${rotation}:${fullWidth}x${fullHeight}:t${tileSize}:${col}:${row}`;
}

export function shouldUseTiledRendering(scale: number, minZoom = DEFAULT_MIN_ZOOM): boolean {
  return scale >= minZoom;
}

export function computeVisibleTiles(
  pageIndex: number,
  pageWidthPx: number,
  pageHeightPx: number,
  viewport: ViewportBounds,
  scale: number,
  options: TileScheduleOptions = {},
): TileRect[] {
  const tileSize = Math.max(64, Math.floor(options.tileSize ?? DEFAULT_TILE_SIZE));
  const overscan = Math.max(0, Math.floor(options.overscan ?? DEFAULT_OVERSCAN));
  const rotation = options.rotation ?? 0;
  const totalCols = Math.max(1, Math.ceil(pageWidthPx / tileSize));
  const totalRows = Math.max(1, Math.ceil(pageHeightPx / tileSize));

  const visLeft = Math.max(0, viewport.scrollLeft);
  const visTop = Math.max(0, viewport.scrollTop);
  const visRight = Math.min(pageWidthPx, visLeft + Math.max(0, viewport.width));
  const visBottom = Math.min(pageHeightPx, visTop + Math.max(0, viewport.height));

  if (visRight <= visLeft || visBottom <= visTop) return [];

  const startCol = Math.max(0, Math.floor(visLeft / tileSize) - overscan);
  const endCol = Math.min(totalCols - 1, Math.ceil(visRight / tileSize) - 1 + overscan);
  const startRow = Math.max(0, Math.floor(visTop / tileSize) - overscan);
  const endRow = Math.min(totalRows - 1, Math.ceil(visBottom / tileSize) - 1 + overscan);

  const tiles: TileRect[] = [];
  for (let row = startRow; row <= endRow; row++) {
    for (let col = startCol; col <= endCol; col++) {
      const x = col * tileSize;
      const y = row * tileSize;
      const width = Math.min(tileSize, pageWidthPx - x);
      const height = Math.min(tileSize, pageHeightPx - y);
      tiles.push({
        key: makeTileKey(pageIndex, col, row, scale, rotation, pageWidthPx, pageHeightPx, tileSize),
        pageIndex,
        col,
        row,
        x,
        y,
        width,
        height,
        scale,
      });
    }
  }
  return tiles;
}

export class TileLruCache<T> {
  private readonly entries = new Map<TileKey, T>();
  private maxTiles: number;
  private readonly onEvict?: (key: TileKey, value: T) => void;

  constructor(maxTiles = 64, onEvict?: (key: TileKey, value: T) => void) {
    this.maxTiles = Math.max(1, Math.floor(maxTiles));
    this.onEvict = onEvict;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: TileKey): boolean {
    return this.entries.has(key);
  }

  get(key: TileKey): T | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: TileKey, value: T): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, value);
    this.evictOverflow();
  }

  setLimit(maxTiles: number): void {
    this.maxTiles = Math.max(1, Math.floor(maxTiles));
    this.evictOverflow();
  }

  clear(): void {
    for (const [key, value] of this.entries) {
      this.onEvict?.(key, value);
    }
    this.entries.clear();
  }

  private evictOverflow(): void {
    while (this.entries.size > this.maxTiles) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      const [key, value] = oldest;
      this.entries.delete(key);
      this.onEvict?.(key, value);
    }
  }
}
