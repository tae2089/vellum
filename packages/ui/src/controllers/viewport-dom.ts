import { focusedElement } from "./a11y-controller.js";

function viewportPadding(viewport: HTMLElement | null): { x: number; y: number; top: number } {
  if (!viewport || typeof globalThis.getComputedStyle !== "function") {
    return { x: 64, y: 64, top: 24 };
  }
  const style = globalThis.getComputedStyle(viewport);
  const pl = Number.parseFloat(style.paddingLeft) || 0;
  const pr = Number.parseFloat(style.paddingRight) || 0;
  const pt = Number.parseFloat(style.paddingTop) || 0;
  const pb = Number.parseFloat(style.paddingBottom) || 0;
  const x = pl + pr;
  const y = pt + pb;
  return { x: x > 0 ? x : 64, y: y > 0 ? y : 64, top: pt > 0 ? pt : 24 };
}

export function pageSlotScrollTop(slot: HTMLElement): number {
  const viewport = slot.closest?.(".viewport") as HTMLElement | null | undefined;
  const top = viewport ? viewportPadding(viewport).top : 24;
  return Math.max(0, slot.offsetTop - top);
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

/** The other page of a facing spread: pages pair up as 1-2, 3-4 and so on. */
const spreadPartner = (pageIndex: number) => pageIndex ^ 1;
const FACING_GAP_PX = 20;

const isFacing = (viewport: HTMLElement) => viewport.classList.contains("view-facing");

/** A wider sibling can keep the viewport horizontally scrolled after a fit. */
export function alignFittedPage(viewport: HTMLElement, slot: HTMLElement): void {
  const partner = isFacing(viewport)
    ? viewport.querySelector(`.page-slot[data-page="${spreadPartner(Number(slot.dataset.page))}"]`)
    : null;
  const own = slot.getBoundingClientRect();
  const other = partner?.getBoundingClientRect() ?? own;
  let left = Math.min(own.left, other.left);
  let width = Math.max(own.right, other.right) - left;
  // At the minimum zoom a spread can stay too wide; then the current page wins.
  if (width > viewport.clientWidth) {
    left = own.left;
    width = own.width;
  }
  const margin = Math.max(0, (viewport.clientWidth - width) / 2);
  const offset = left - viewport.getBoundingClientRect().left;
  viewport.scrollLeft += offset - viewport.clientLeft - margin;
}

export function computeFitWidthZoom(
  root: ParentNode,
  page: { width: number; height: number },
  rotation: number,
  gap = 0,
): number | null {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  if (!viewport) return null;
  const base = rotation % 180 !== 0 ? page.height : page.width;
  return Math.max(200, viewport.clientWidth - viewportPadding(viewport).x - gap) / base;
}

/** Gap between a page that fits the view and the page bar floating below it. */
const PAGE_BAR_GAP_PX = 8;

export function computeFitPageZoom(
  root: ParentNode,
  page: { width: number; height: number },
  rotation: number,
  gap = 0,
): number | null {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  if (!viewport) return null;
  const swapped = rotation % 180 !== 0;
  const w = swapped ? page.height : page.width;
  const h = swapped ? page.width : page.height;
  const pad = viewportPadding(viewport);
  const zx = Math.max(200, viewport.clientWidth - pad.x - gap) / w;
  // Measured, because the bar wraps in a narrow view and follows --vellum-scale.
  const bar = root.querySelector<HTMLElement>(".viewer-dock")?.offsetHeight;
  const below = bar ? bar + PAGE_BAR_GAP_PX : 0;
  const zy = Math.max(200, viewport.clientHeight - pad.y - below) / h;
  return Math.min(zx, zy);
}

/** Zoom that fits a page, or in facing view the page's whole spread (#2588). */
export function computeFitZoom(
  root: ParentNode,
  pages: readonly { width: number; height: number }[],
  pageIndex: number,
  rotation: number,
  mode: "width" | "page",
): number | null {
  const compute = mode === "page" ? computeFitPageZoom : computeFitWidthZoom;
  const viewport = root.querySelector<HTMLElement>(".viewport");
  const page = pages[pageIndex];
  if (!viewport || !page) return null;
  const partner = isFacing(viewport) ? pages[spreadPartner(pageIndex)] : undefined;
  if (!partner) return compute(root, page, rotation);
  const [a, b] = [page, partner].map((p) =>
    rotation % 180 !== 0 ? { width: p.height, height: p.width } : p,
  );
  const spread = { width: a.width + b.width, height: Math.max(a.height, b.height) };
  return compute(root, spread, 0, FACING_GAP_PX);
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
