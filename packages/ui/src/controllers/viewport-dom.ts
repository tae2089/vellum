import { focusedElement } from "./a11y-controller.js";

export function pageSlotScrollTop(slot: HTMLElement): number {
  return Math.max(0, slot.offsetTop - 24);
}

export function scrollToPageSlot(root: ParentNode, pageNumber: number): void {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  const slot = root.querySelector<HTMLElement>(`.page-slot[data-page="${pageNumber - 1}"]`);
  if (viewport && slot) {
    const targetTop = pageSlotScrollTop(slot);
    const distance = Math.abs(targetTop - viewport.scrollTop);
    const farThreshold = Math.max(1200, viewport.clientHeight * 2);
    const options: ScrollToOptions = {
      top: targetTop,
      behavior: distance > farThreshold ? "auto" : "smooth",
    };
    if (
      viewport.classList?.contains("view-facing") &&
      viewport.scrollWidth > viewport.clientWidth
    ) {
      const x =
        slot.getBoundingClientRect().left -
        viewport.getBoundingClientRect().left -
        viewport.clientLeft;
      if (x < 0 || x + slot.offsetWidth > viewport.clientWidth) {
        const margin = Math.max(0, (viewport.clientWidth - slot.offsetWidth) / 2);
        // Move both axes together before the next wheel event can interrupt
        // a spread change and leave the previous column on screen.
        options.behavior = "instant";
        options.left = Math.max(0, viewport.scrollLeft + x - margin);
      }
    }
    viewport.scrollTo(options);
  }
}

/** A wider sibling can keep the viewport horizontally scrolled after a fit. */
export function alignFittedPage(viewport: HTMLElement, slot: HTMLElement): void {
  const left = slot.getBoundingClientRect().left - viewport.getBoundingClientRect().left;
  const margin = Math.max(0, (viewport.clientWidth - slot.offsetWidth) / 2);
  viewport.scrollLeft += left - viewport.clientLeft - margin;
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

const searchOrigins = new WeakMap<HTMLInputElement, HTMLElement>();
const pendingSearch = new WeakMap<ParentNode, symbol>();

export async function openViewerSearch(
  root: ParentNode,
  open: () => Promise<boolean> | undefined,
  fromToolbar = false,
): Promise<void> {
  const before = focusedElement(root);
  const origin = fromToolbar ? null : root.querySelector<HTMLElement>(":focus");
  const request = Symbol();
  pendingSearch.set(root, request);
  // Read the new updateComplete promise after opening, even when Lit defers a frame.
  await open();
  if (pendingSearch.get(root) !== request) return;
  pendingSearch.delete(root);
  if (!root.isConnected || focusedElement(root) !== before) return;
  const input = root.querySelector<HTMLInputElement>(".search-input");
  if (!input) return;
  if (fromToolbar) searchOrigins.delete(input);
  if (origin && !origin.closest(".search-bar")) searchOrigins.set(input, origin);
  input.focus();
  input.select();
}

export function restoreSearchFocus(root: ParentNode): void {
  pendingSearch.delete(root);
  const input = root.querySelector<HTMLInputElement>(".search-input");
  const origin = input && searchOrigins.get(input);
  const toggle = root.querySelector<HTMLButtonElement>('[data-action="toggle-search"]');
  if (origin?.isConnected && !origin.matches(":disabled")) origin.focus();
  else toggle?.focus();
}

/**
 * Scales scroll offsets around a focal viewport anchor `(x, y)` so zoom buttons
 * and pinch-to-zoom keep the viewed page in place (#422).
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
