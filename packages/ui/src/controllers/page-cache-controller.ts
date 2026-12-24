export const DEFAULT_MAX_CACHED_PAGES = 14;

export interface CanvasLike {
  width: number;
  height: number;
}

export class PageCacheController {
  private readonly entries = new Map<number, CanvasLike>();
  private maxPages: number;

  constructor(maxPages = DEFAULT_MAX_CACHED_PAGES) {
    this.maxPages = Math.max(1, Math.floor(maxPages));
  }

  get limit(): number {
    return this.maxPages;
  }

  setLimit(maxPages: number): number[] {
    this.maxPages = Math.max(1, Math.floor(maxPages));
    return this.evictOverflow();
  }

  has(pageIndex: number): boolean {
    return this.entries.has(pageIndex);
  }

  size(): number {
    return this.entries.size;
  }

  touch(pageIndex: number): void {
    const existing = this.entries.get(pageIndex);
    if (!existing) {
      return;
    }
    this.entries.delete(pageIndex);
    this.entries.set(pageIndex, existing);
  }

  markRendered(pageIndex: number, canvas: CanvasLike): number[] {
    if (this.entries.has(pageIndex)) {
      this.entries.delete(pageIndex);
    }
    this.entries.set(pageIndex, canvas);
    return this.evictOverflow();
  }

  remove(pageIndex: number): void {
    const canvas = this.entries.get(pageIndex);
    if (canvas) {
      releaseCanvas(canvas);
      this.entries.delete(pageIndex);
    }
  }

  clear(): void {
    for (const canvas of this.entries.values()) {
      releaseCanvas(canvas);
    }
    this.entries.clear();
  }

  private evictOverflow(): number[] {
    const evicted: number[] = [];
    while (this.entries.size > this.maxPages) {
      const oldest = this.entries.entries().next();
      if (oldest.done) {
        break;
      }
      const [pageIndex, canvas] = oldest.value;
      releaseCanvas(canvas);
      this.entries.delete(pageIndex);
      evicted.push(pageIndex);
    }
    return evicted;
  }
}

function releaseCanvas(canvas: CanvasLike): void {
  canvas.width = 0;
  canvas.height = 0;
}
