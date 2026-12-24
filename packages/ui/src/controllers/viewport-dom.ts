export function scrollToPageSlot(root: ParentNode, pageNumber: number): void {
  const viewport = root.querySelector<HTMLElement>(".viewport");
  const slot = root.querySelector<HTMLElement>(`.page-slot[data-page="${pageNumber - 1}"]`);
  if (viewport && slot) {
    viewport.scrollTo({ top: Math.max(0, slot.offsetTop - 24), behavior: "smooth" });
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

export function focusSearchInput(root: ParentNode): void {
  const input = root.querySelector<HTMLInputElement>(".search-input");
  if (!input) return;
  input.focus();
  input.select();
}
