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

  setLimit(maxPages: number, protectedPages?: ReadonlySet<number>): number[] {
    this.maxPages = Math.max(1, Math.floor(maxPages));
    return this.evictOverflow(protectedPages);
  }

  has(pageIndex: number): boolean {
    return this.entries.has(pageIndex);
  }

  get(pageIndex: number): CanvasLike | undefined {
    return this.entries.get(pageIndex);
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

  markRendered(
    pageIndex: number,
    canvas: CanvasLike,
    protectedPages?: ReadonlySet<number>,
  ): number[] {
    for (const [existingPage, existingCanvas] of this.entries.entries()) {
      if (existingPage !== pageIndex && existingCanvas === canvas) {
        this.entries.delete(existingPage);
      }
    }
    if (this.entries.has(pageIndex)) {
      this.entries.delete(pageIndex);
    }
    this.entries.set(pageIndex, canvas);
    return this.evictOverflow(protectedPages);
  }

  prune(protectedPages?: ReadonlySet<number>): number[] {
    return this.evictOverflow(protectedPages);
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

  private evictOverflow(protectedPages?: ReadonlySet<number>): number[] {
    const evicted: number[] = [];
    for (const [pageIndex, canvas] of this.entries.entries()) {
      if (this.entries.size <= this.maxPages) {
        break;
      }
      if (protectedPages?.has(pageIndex)) {
        continue;
      }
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
