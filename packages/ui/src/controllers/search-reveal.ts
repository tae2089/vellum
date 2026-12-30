import type { Rotation, SearchMatch } from "@vellum-sdk/core";
import { transformNormalizedRect } from "../components/text-layer.js";

/** Scroll offset that shows `start..end`, or the current one when it already does. */
function revealAxis(scroll: number, start: number, end: number, size: number): number {
  if (start >= 0 && end <= size) return scroll;
  // Centre the match; a match larger than the viewport starts at its edge.
  return Math.max(0, scroll + start - Math.max(0, (size - (end - start)) / 2));
}

function matchScrollTarget(root: ParentNode, match: SearchMatch, rotation: Rotation) {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  const slot = root.querySelector<HTMLElement>(`.page-slot[data-page="${match.pageIndex}"]`);
  if (!viewport || !slot || match.rects.length === 0) return null;
  const rects = match.rects.map((rect) => transformNormalizedRect(rect, rotation));
  const page = slot.getBoundingClientRect();
  const view = viewport.getBoundingClientRect();
  const x = page.left - view.left - viewport.clientLeft;
  const y = page.top - view.top - viewport.clientTop;
  const left = revealAxis(
    viewport.scrollLeft,
    x + Math.min(...rects.map((r) => r.left)) * page.width,
    x + Math.max(...rects.map((r) => r.left + r.width)) * page.width,
    viewport.clientWidth,
  );
  const top = revealAxis(
    viewport.scrollTop,
    y + Math.min(...rects.map((r) => r.top)) * page.height,
    y + Math.max(...rects.map((r) => r.top + r.height)) * page.height,
    viewport.clientHeight,
  );
  return { viewport, left, top };
}

export function isMatchVisible(root: ParentNode, match: SearchMatch, rotation: Rotation): boolean {
  const target = matchScrollTarget(root, match, rotation);
  if (!target) return false;
  const { viewport, left, top } = target;
  return left === viewport.scrollLeft && top === viewport.scrollTop;
}

/** Scroll a search match into view on both axes, without moving when it is visible (#2618). */
export function scrollToMatch(root: ParentNode, match: SearchMatch, rotation: Rotation): boolean {
  const target = matchScrollTarget(root, match, rotation);
  if (!target) return false;
  const { viewport, left, top } = target;
  const near = Math.abs(top - viewport.scrollTop) <= Math.max(1200, viewport.clientHeight * 2);
  const vertical = left === viewport.scrollLeft && top !== viewport.scrollTop;
  // Scrolling to the current offset also stops a smooth scroll to an earlier match.
  viewport.scrollTo({ left, top, behavior: vertical && near ? "smooth" : "instant" });
  return true;
}
