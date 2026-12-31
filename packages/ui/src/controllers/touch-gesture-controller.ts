/**
 * Scales ink width using the average pressure of active pen samples in (0, 1].
 * Width interpolates from 0.5× to 1× at neutral pressure, then to 1.8× at full pressure.
 */
export function scaleInkStrokeWidth(baseWidth: number, pressures: readonly number[]): number {
  const valid = pressures.filter((p) => Number.isFinite(p) && p > 0 && p <= 1);
  if (valid.length === 0) return baseWidth;
  const avg = valid.reduce((sum, p) => sum + p, 0) / valid.length;
  const neutralPressure = 0.5;
  if (avg === neutralPressure) return baseWidth;
  const minFactor = 0.5;
  const maxFactor = 1.8;
  const factor =
    avg < neutralPressure
      ? minFactor + (1 - minFactor) * (avg / neutralPressure)
      : 1 + (maxFactor - 1) * ((avg - neutralPressure) / (1 - neutralPressure));
  return Number((baseWidth * factor).toFixed(5));
}

function touchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

export interface ZoomAnchorPoint {
  x: number;
  y: number;
}

/**
 * Tracks two-finger pinch-to-zoom and Ctrl/Cmd+wheel zoom gestures on a viewport
 * scroll container and invokes `onZoomChange` with clamped zoom values `[0.25, 4]`
 * and focal anchor (#422).
 */
export class TouchGestureController {
  private viewport: HTMLElement | null = null;
  private startDistance = 0;
  private startZoom = 1;
  private onPinch?: () => void;
  private getZoom: () => number = () => 1;
  private onZoomChange: ((zoom: number, anchor?: ZoomAnchorPoint) => void) | null = null;

  private readonly onTouchStart = (e: TouchEvent) => {
    if (e.touches.length === 2 && e.touches[0] && e.touches[1]) {
      this.startDistance = touchDistance(e.touches[0], e.touches[1]);
      this.startZoom = this.getZoom();
    }
  };

  private readonly onTouchMove = (e: TouchEvent) => {
    if (e.touches.length !== 2 || !e.touches[0] || !e.touches[1] || this.startDistance <= 0) return;
    e.preventDefault();
    const t1 = e.touches[0];
    const t2 = e.touches[1];
    const dist = touchDistance(t1, t2);
    const rawZoom = this.startZoom * (dist / this.startDistance);
    const requested = Math.round(rawZoom * 100) / 100;
    // A pinch is still a gesture when already at the zoom limit.
    if (Math.abs(requested - this.startZoom) >= 0.02) this.onPinch?.();
    const clamped = Math.min(4, Math.max(0.25, requested));
    if (Math.abs(clamped - this.getZoom()) >= 0.02) {
      const rect =
        typeof this.viewport?.getBoundingClientRect === "function"
          ? this.viewport.getBoundingClientRect()
          : null;
      const anchor = rect
        ? {
            x: (t1.clientX + t2.clientX) / 2 - rect.left,
            y: (t1.clientY + t2.clientY) / 2 - rect.top,
          }
        : undefined;
      if (anchor) this.onZoomChange?.(clamped, anchor);
      else this.onZoomChange?.(clamped);
    }
  };

  private readonly onTouchEnd = (e: TouchEvent) => {
    if (e.touches.length < 2) this.startDistance = 0;
  };

  private readonly onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dy = Math.max(-240, Math.min(240, e.deltaY * scale));
    if (dy === 0) return;
    const current = this.getZoom();
    const nextZoom = Math.min(
      4,
      Math.max(0.25, Math.round(current * Math.exp(-dy * 0.0025) * 100) / 100),
    );
    if (Math.abs(nextZoom - current) < 0.01) return;
    this.onPinch?.();
    const rect =
      typeof this.viewport?.getBoundingClientRect === "function"
        ? this.viewport.getBoundingClientRect()
        : null;
    if (rect) {
      this.onZoomChange?.(nextZoom, { x: e.clientX - rect.left, y: e.clientY - rect.top });
    } else {
      this.onZoomChange?.(nextZoom);
    }
  };

  attach(
    viewport: HTMLElement | null,
    getZoom: () => number,
    onZoomChange: (zoom: number, anchor?: ZoomAnchorPoint) => void,
    onPinch?: () => void,
  ): void {
    if (!viewport) {
      this.detach();
      return;
    }
    this.onPinch = onPinch;
    this.getZoom = getZoom;
    this.onZoomChange = onZoomChange;
    if (this.viewport === viewport) return;
    this.detachListeners();
    this.viewport = viewport;
    viewport.addEventListener("touchstart", this.onTouchStart, { passive: true });
    viewport.addEventListener("touchmove", this.onTouchMove, { passive: false });
    viewport.addEventListener("touchend", this.onTouchEnd, { passive: true });
    viewport.addEventListener("touchcancel", this.onTouchEnd, { passive: true });
    viewport.addEventListener("wheel", this.onWheel, { passive: false });
  }

  detach(): void {
    this.detachListeners();
    this.viewport = null;
    this.onZoomChange = null;
    this.onPinch = undefined;
    this.startDistance = 0;
  }

  private detachListeners(): void {
    if (!this.viewport) return;
    this.viewport.removeEventListener("touchstart", this.onTouchStart);
    this.viewport.removeEventListener("touchmove", this.onTouchMove);
    this.viewport.removeEventListener("touchend", this.onTouchEnd);
    this.viewport.removeEventListener("touchcancel", this.onTouchEnd);
    this.viewport.removeEventListener("wheel", this.onWheel);
  }
}
