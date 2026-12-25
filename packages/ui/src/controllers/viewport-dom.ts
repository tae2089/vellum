export function scrollToPageSlot(root: ParentNode, pageNumber: number): void {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  const slot = root.querySelector<HTMLElement>(`.page-slot[data-page="${pageNumber - 1}"]`);
  if (viewport && slot) {
    const targetTop = Math.max(0, slot.offsetTop - 24);
    const distance = Math.abs(targetTop - viewport.scrollTop);
    const farThreshold = Math.max(1200, viewport.clientHeight * 2);
    viewport.scrollTo({ top: targetTop, behavior: distance > farThreshold ? "auto" : "smooth" });
  }
}

export function computeFitWidthZoom(
  root: ParentNode,
  page: { width: number; height: number },
  rotation: number,
): number | null {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  if (!viewport) return null;
  const base = rotation % 180 !== 0 ? page.height : page.width;
  return Math.max(200, viewport.clientWidth - 64) / base;
}

export function computeFitPageZoom(
  root: ParentNode,
  page: { width: number; height: number },
  rotation: number,
): number | null {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  if (!viewport) return null;
  const swapped = rotation % 180 !== 0;
  const w = swapped ? page.height : page.width;
  const h = swapped ? page.width : page.height;
  const zx = Math.max(200, viewport.clientWidth - 64) / w;
  const zy = Math.max(200, viewport.clientHeight - 64) / h;
  return Math.min(zx, zy);
}

export function computeFitZoom(
  root: ParentNode,
  page: { width: number; height: number },
  rotation: number,
  mode: "width" | "page",
): number | null {
  return mode === "page"
    ? computeFitPageZoom(root, page, rotation)
    : computeFitWidthZoom(root, page, rotation);
}

export function focusSearchInput(root: ParentNode): void {
  const input = root.querySelector<HTMLInputElement>(".search-input");
  if (!input) return;
  input.focus();
  input.select();
}

/**
 * Scales scroll offsets around a focal viewport anchor `(x, y)` so zoom buttons,
 * fit-width/fit-page, and pinch-to-zoom keep the viewed page in place (#422).
 */
export function scaleScrollForZoomAnchor(
  viewport: HTMLElement,
  oldZoom: number,
  newZoom: number,
  prevScrollTop: number,
  prevScrollLeft: number,
  anchor?: { x: number; y: number },
): void {
  if (!(oldZoom > 0) || !(newZoom > 0) || Math.abs(newZoom - oldZoom) < 1e-6) return;
  const ratio = newZoom / oldZoom;
  const ax = anchor?.x ?? viewport.clientWidth / 2;
  const ay = anchor?.y ?? viewport.clientHeight / 2;
  viewport.scrollTop = Math.max(0, Math.round((prevScrollTop + ay) * ratio - ay));
  viewport.scrollLeft = Math.max(0, Math.round((prevScrollLeft + ax) * ratio - ax));
}
