export function computeVisiblePageNumber(viewport: HTMLElement): number | null {
  const slots = viewport.querySelectorAll<HTMLElement>(".page-slot");
  if (slots.length === 0) return null;

  const viewTop = viewport.scrollTop;
  const viewHeight = viewport.clientHeight;
  const viewBottom = viewTop + viewHeight;

  let bestPage: number | null = null;
  let bestVisible = -1;

  for (const slot of slots) {
    const idx = Number(slot.dataset.page);
    if (!Number.isFinite(idx)) continue;
    const slotTop = slot.offsetTop;
    const slotHeight = slot.offsetHeight;
    if (viewHeight > 0 && slotHeight > 0) {
      const visible = Math.max(
        0,
        Math.min(slotTop + slotHeight, viewBottom) - Math.max(slotTop, viewTop),
      );
      if (visible > bestVisible) {
        bestVisible = visible;
        bestPage = idx + 1;
      }
    } else if (bestPage === null) {
      bestPage = idx + 1;
    }
  }
  return bestPage;
}

export class ViewportScrollSync {
  private viewport: HTMLElement | null = null;
  private onPageDetected: ((page: number) => void) | null = null;
  private pendingTargetPage: number | null = null;
  private targetTimer: ReturnType<typeof setTimeout> | null = null;
  private enabled = true;

  private readonly onScroll = () => this.handleScroll();
  private readonly onScrollEnd = () => {
    this.clearTargetLock();
    this.handleScroll();
  };

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  lockTarget(pageNumber: number): void {
    this.clearTargetLock();
    this.pendingTargetPage = pageNumber;
    this.targetTimer = setTimeout(() => {
      this.pendingTargetPage = null;
      this.targetTimer = null;
    }, 600);
  }

  attach(viewport: HTMLElement, onPageDetected: (page: number) => void): void {
    this.onPageDetected = onPageDetected;
    if (this.viewport === viewport) return;
    this.detachListeners();
    this.viewport = viewport;
    viewport.addEventListener("scroll", this.onScroll, { passive: true });
    viewport.addEventListener("scrollend", this.onScrollEnd, { passive: true });
  }

  detach(): void {
    this.clearTargetLock();
    this.detachListeners();
    this.viewport = null;
    this.onPageDetected = null;
  }

  private detachListeners(): void {
    if (!this.viewport) return;
    this.viewport.removeEventListener("scroll", this.onScroll);
    this.viewport.removeEventListener("scrollend", this.onScrollEnd);
  }

  private clearTargetLock(): void {
    this.pendingTargetPage = null;
    if (this.targetTimer !== null) {
      clearTimeout(this.targetTimer);
      this.targetTimer = null;
    }
  }

  private handleScroll(): void {
    if (!this.enabled || !this.viewport || !this.onPageDetected) return;
    const detected = computeVisiblePageNumber(this.viewport);
    if (detected === null) return;
    if (this.pendingTargetPage !== null) {
      if (detected !== this.pendingTargetPage) return;
      this.clearTargetLock();
    }
    this.onPageDetected(detected);
  }
}
