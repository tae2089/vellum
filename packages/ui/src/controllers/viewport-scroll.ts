import { pageSlotScrollTop } from "./viewport-dom.js";

export type ScrollPageFallback = (scrollTop: number, clientHeight: number) => number | null;

function findMostVisibleSlotPage(
  slots: NodeListOf<HTMLElement>,
  viewTop: number,
  viewHeight: number,
  facing?: DOMRect,
): { bestPage: number | null; firstIdxPage: number | null } {
  const viewBottom = viewTop + viewHeight;
  let bestPage: number | null = null;
  let bestVisible = 0;
  let firstIdxPage: number | null = null;

  for (const slot of slots) {
    const idx = Number(slot.dataset.page);
    if (!Number.isFinite(idx)) continue;
    if (firstIdxPage === null) firstIdxPage = idx + 1;
    if (viewHeight <= 0 || slot.offsetHeight <= 0) continue;
    let visible = Math.max(
      0,
      Math.min(slot.offsetTop + slot.offsetHeight, viewBottom) - Math.max(slot.offsetTop, viewTop),
    );
    // Pages in a spread share a row. Vertical overlap alone always favors
    // the first page, even after the second has scrolled into view.
    if (facing && visible > 0) {
      const rect = slot.getBoundingClientRect();
      visible *= Math.max(0, Math.min(facing.right, rect.right) - Math.max(facing.left, rect.left));
    }
    if (visible > bestVisible) {
      bestVisible = visible;
      bestPage = idx + 1;
    }
  }
  return { bestPage, firstIdxPage };
}

export function computeVisiblePageNumber(
  viewport: HTMLElement,
  fallback?: ScrollPageFallback | null,
): number | null {
  const slots = viewport.querySelectorAll<HTMLElement>(".page-slot");
  const viewTop = viewport.scrollTop;
  const viewHeight = viewport.clientHeight;
  if (slots.length === 0) return fallback ? fallback(viewTop, viewHeight) : null;

  const { bestPage, firstIdxPage } = findMostVisibleSlotPage(
    slots,
    viewTop,
    viewHeight,
    viewport.classList?.contains("view-facing") ? viewport.getBoundingClientRect() : undefined,
  );
  if (bestPage !== null) return bestPage;
  const estimated = fallback?.(viewTop, viewHeight) ?? null;
  return estimated ?? firstIdxPage;
}

export class ViewportScrollSync {
  private viewport: HTMLElement | null = null;
  private onPageDetected: ((page: number) => void) | null = null;
  private fallbackEstimator: ScrollPageFallback | null = null;
  private pendingTargetPage: number | null = null;
  private targetReached: (() => boolean) | null = null;
  private targetTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private rafId: number | null = null;
  private enabled = true;

  private supportsScrollEnd(): boolean {
    return (
      (typeof window !== "undefined" && "onscrollend" in window) ||
      Boolean(this.viewport && "onscrollend" in this.viewport)
    );
  }

  private readonly onScroll = () => {
    if (!this.enabled || !this.viewport || !this.onPageDetected) return;
    if (this.pendingTargetPage !== null) this.refreshTargetTimeout();
    if (!this.supportsScrollEnd() && this.pendingTargetPage !== null) {
      if (this.idleTimer !== null) clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        this.onScrollEnd();
      }, 150);
    }
    if (typeof requestAnimationFrame !== "function") {
      this.handleScroll();
      return;
    }
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.handleScroll();
    });
  };
  private readonly onScrollEnd = () => {
    this.cancelPendingRaf();
    const reached = this.reachedExplicitTarget();
    this.clearTargetLock();
    if (!reached) this.handleScroll();
  };

  // A short target may never win the visible-area comparison. Keep it when
  // the requested scroll completed, including at a clamped document end.
  private reachedExplicitTarget(): boolean {
    const viewport = this.viewport;
    const page = this.pendingTargetPage;
    if (page !== null && this.targetReached) return this.targetReached();
    if (
      !viewport ||
      page === null ||
      viewport.scrollHeight <= viewport.clientHeight ||
      viewport.classList?.contains("view-facing")
    )
      return false;
    const slot = viewport.querySelector<HTMLElement>(`.page-slot[data-page="${page - 1}"]`);
    if (!slot) return false;
    const limit = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    return Math.abs(Math.min(pageSlotScrollTop(slot), limit) - viewport.scrollTop) <= 1;
  }

  private cancelPendingRaf(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** `reached` replaces the page-top check for targets inside a page, such as a search match. */
  lockTarget(pageNumber: number, reached?: () => boolean): void {
    this.clearTargetLock();
    this.pendingTargetPage = pageNumber;
    this.targetReached = reached ?? null;
    this.refreshTargetTimeout();
  }

  private refreshTargetTimeout(): void {
    if (this.targetTimer !== null) clearTimeout(this.targetTimer);
    this.targetTimer = setTimeout(
      () => {
        this.pendingTargetPage = null;
        this.targetTimer = null;
      },
      this.supportsScrollEnd() ? 1500 : 600,
    );
  }

  attach(
    viewport: HTMLElement,
    onPageDetected: (page: number) => void,
    fallbackEstimator?: ScrollPageFallback | null,
  ): void {
    this.onPageDetected = onPageDetected;
    this.fallbackEstimator = fallbackEstimator ?? null;
    if (this.viewport === viewport) return;
    this.detachListeners();
    this.viewport = viewport;
    viewport.addEventListener("scroll", this.onScroll, { passive: true });
    viewport.addEventListener("scrollend", this.onScrollEnd, { passive: true });
  }

  detach(): void {
    this.cancelPendingRaf();
    this.clearTargetLock();
    this.detachListeners();
    this.viewport = null;
    this.onPageDetected = null;
    this.fallbackEstimator = null;
  }

  private detachListeners(): void {
    if (!this.viewport) return;
    this.viewport.removeEventListener("scroll", this.onScroll);
    this.viewport.removeEventListener("scrollend", this.onScrollEnd);
  }

  private clearTargetLock(): void {
    this.targetReached = null;
    this.pendingTargetPage = null;
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.targetTimer !== null) {
      clearTimeout(this.targetTimer);
      this.targetTimer = null;
    }
  }

  private handleScroll(): void {
    if (!this.enabled || !this.viewport || !this.onPageDetected) return;
    // When every row fits, a scroll reset from the previous document (or a
    // horizontal pan) cannot identify a new page. Facing spreads still can.
    if (
      this.viewport.clientHeight > 0 &&
      this.viewport.scrollHeight <= this.viewport.clientHeight &&
      !this.viewport.classList?.contains("view-facing")
    )
      return;
    const detected = computeVisiblePageNumber(this.viewport, this.fallbackEstimator);
    if (detected === null) return;
    if (this.pendingTargetPage !== null) {
      if (detected !== this.pendingTargetPage) return;
      if (this.viewport.classList?.contains("view-facing")) this.clearTargetLock();
    }
    this.onPageDetected(detected);
  }
}
